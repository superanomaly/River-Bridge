import { contentText } from './prompt.js';
import { randomId } from './ids.js';

const SYSTEM_FINGERPRINT = 'fp_rp_gateway';
const ITEM_ID_BYTES = 9;

function threadInfo(out, extra = {}) {
  return {
    thread_id: out.result.threadId,
    outcome: out.result.outcome,
    effort: out.effort,
    ...extra,
    usage_estimated: true,
  };
}

export function buildChatCompletion(out, { id, created }) {
  return {
    id,
    object: 'chat.completion',
    created,
    model: out.model,
    choices: [
      {
        index: 0,
        message: {
          role: 'assistant',
          content: out.toolCalls ? null : out.text,
          ...(out.toolCalls ? { tool_calls: out.toolCalls } : {}),
          ...(out.effort ? { reasoning_effort: out.effort } : {}),
        },
        finish_reason: out.finishReason,
        logprobs: null,
      },
    ],
    usage: out.usage,
    system_fingerprint: SYSTEM_FINGERPRINT,
    x_river_pilot: threadInfo(out, {
      ...(out.result.question ? { question: out.result.question } : {}),
      ...(out.result.approval ? { approval: out.result.approval } : {}),
      ...(out.truncated ? { truncated: true } : {}),
      ...(out.tools.length ? { tools: out.tools.map((tool) => tool.name) } : {}),
    }),
  };
}

export function buildTextCompletion(out, { id, created }) {
  return {
    id,
    object: 'text_completion',
    created,
    model: out.model,
    choices: [{ text: out.text, index: 0, logprobs: null, finish_reason: out.finishReason }],
    usage: out.usage,
    system_fingerprint: SYSTEM_FINGERPRINT,
    x_river_pilot: threadInfo(out),
  };
}

export function sseChat(res, out, completion, { includeUsage = false } = {}) {
  const send = (chunk) => res.write(`data: ${JSON.stringify(chunk)}\n\n`);
  const { id, created, model } = completion;
  const base = { id, object: 'chat.completion.chunk', created, model, system_fingerprint: SYSTEM_FINGERPRINT };
  const chunk = (delta, finishReason) => ({ ...base, choices: [{ index: 0, delta, finish_reason: finishReason, logprobs: null }] });
  send(chunk({ role: 'assistant' }, null));
  if (out.toolCalls) {
    out.toolCalls.forEach((call, index) => {
      send(chunk({ tool_calls: [{ index, id: call.id, type: 'function', function: call.function }] }, null));
    });
  } else if (out.text) {
    send(chunk({ content: out.text }, null));
  }
  send(chunk({}, out.finishReason));
  if (includeUsage) send({ ...base, choices: [], usage: out.usage });
  res.write('data: [DONE]\n\n');
  res.end();
}

export function sseTextCompletion(res, out, { id, created }) {
  const base = { id, object: 'text_completion', created, model: out.model, system_fingerprint: SYSTEM_FINGERPRINT };
  if (out.text) {
    res.write(`data: ${JSON.stringify({ ...base, choices: [{ text: out.text, index: 0, logprobs: null, finish_reason: null }] })}\n\n`);
  }
  res.write(`data: ${JSON.stringify({ ...base, choices: [{ text: '', index: 0, logprobs: null, finish_reason: out.finishReason }], usage: out.usage })}\n\n`);
  res.write('data: [DONE]\n\n');
  res.end();
}

function functionCallItem(item) {
  return {
    role: 'tool',
    tool_call_id: item.call_id ?? item.id ?? '',
    name: item.name ?? '',
    content: typeof item.output === 'string' ? item.output : JSON.stringify(item.output ?? ''),
  };
}

function assistantFunctionCallItem(item) {
  return {
    role: 'assistant',
    content: '',
    tool_calls: [
      {
        id: item.call_id ?? item.id ?? '',
        type: 'function',
        function: {
          name: item.name ?? '',
          arguments: typeof item.arguments === 'string' ? item.arguments : JSON.stringify(item.arguments ?? {}),
        },
      },
    ],
  };
}

function rolesItem(item) {
  return {
    role: String(item.role),
    content: contentText(item.content ?? item.text ?? ''),
    ...(item.name ? { name: item.name } : {}),
    ...(item.tool_calls ? { tool_calls: item.tool_calls } : {}),
  };
}

export function inputToMessages(input, instructions) {
  const messages = [];
  if (instructions) messages.push({ role: 'system', content: String(instructions) });
  if (typeof input === 'string') {
    messages.push({ role: 'user', content: input });
  } else if (Array.isArray(input)) {
    for (const item of input) {
      if (typeof item === 'string') {
        messages.push({ role: 'user', content: item });
        continue;
      }
      if (!item || typeof item !== 'object') continue;
      if (item.type === 'function_call_output') messages.push(functionCallItem(item));
      else if (item.type === 'function_call') messages.push(assistantFunctionCallItem(item));
      else if (item.role) messages.push(rolesItem(item));
    }
  } else if (input && typeof input === 'object' && input.role) {
    messages.push({ role: String(input.role), content: contentText(input.content ?? '') });
  }
  if (!messages.some((message) => message.role === 'user')) messages.push({ role: 'user', content: '' });
  return messages;
}

export function responsePayload(out, id, createdAt) {
  const output = out.toolCalls
    ? out.toolCalls.map((call) => ({
        id: `fc_${randomId(ITEM_ID_BYTES)}`,
        type: 'function_call',
        status: 'completed',
        call_id: call.id,
        name: call.function.name,
        arguments: call.function.arguments,
      }))
    : [
        {
          id: `msg_${randomId(ITEM_ID_BYTES)}`,
          type: 'message',
          status: out.truncated ? 'incomplete' : 'completed',
          role: 'assistant',
          content: out.text ? [{ type: 'output_text', text: out.text, annotations: [] }] : [],
        },
      ];
  const incomplete = Boolean(out.truncated);
  return {
    id,
    object: 'response',
    created_at: createdAt,
    status: incomplete ? 'incomplete' : 'completed',
    error: null,
    incomplete_details: incomplete ? { reason: 'max_output_tokens' } : null,
    instructions: null,
    model: out.model,
    output,
    output_text: out.toolCalls ? '' : out.text,
    parallel_tool_calls: true,
    temperature: 1,
    top_p: 1,
    max_output_tokens: out.maxTokens || null,
    previous_response_id: null,
    store: false,
    usage: {
      input_tokens: out.usage.prompt_tokens,
      input_tokens_details: { cached_tokens: out.usage.prompt_tokens_details.cached_tokens },
      output_tokens: out.usage.completion_tokens,
      output_tokens_details: { reasoning_tokens: out.usage.completion_tokens_details.reasoning_tokens },
      total_tokens: out.usage.total_tokens,
    },
    x_river_pilot: threadInfo(out, { ...(out.truncated ? { truncated: true } : {}) }),
  };
}

export function sseResponses(res, out, payload) {
  let sequence = 0;
  const send = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, sequence_number: sequence++, ...data })}\n\n`);
  send('response.created', { response: { ...payload, status: 'in_progress', output: [] } });
  if (out.toolCalls) {
    for (const item of payload.output) send('response.output_item.added', { output_index: 0, item });
    for (const item of payload.output) send('response.output_item.done', { output_index: 0, item });
  } else {
    send('response.output_item.added', { output_index: 0, item: payload.output[0] });
    if (out.text) send('response.output_text.delta', { item_id: payload.output[0].id, output_index: 0, content_index: 0, delta: out.text });
    send('response.output_item.done', { output_index: 0, item: payload.output[0] });
  }
  send(payload.status === 'incomplete' ? 'response.incomplete' : 'response.completed', { response: payload });
  res.end();
}
