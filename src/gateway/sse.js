import { randomId } from './ids.js';

const SYSTEM_FINGERPRINT = 'fp_rp_gateway';
const ITEM_ID_BYTES = 9;
const REASONING_ID_PREFIX = 'rs_';
const MESSAGE_ID_PREFIX = 'msg_';

function tailOf(full, sent) {
  const text = String(full ?? '');
  if (!text) return '';
  if (!sent) return text;
  if (text.startsWith(sent)) return text.slice(sent.length);
  return '';
}

function aborted(res) {
  return res.writableEnded || res.destroyed;
}

export function createChatStream(res, { id, created, model, includeUsage = false }) {
  const base = { id, object: 'chat.completion.chunk', created, model, system_fingerprint: SYSTEM_FINGERPRINT };
  let sentReasoning = '';
  let sentContent = '';
  let finished = false;
  const write = (delta, finishReason = null) => {
    if (finished) return;
    res.write(`data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta, finish_reason: finishReason, logprobs: null }] })}\n\n`);
  };

  write({ role: 'assistant' });

  return {
    aborted() {
      return aborted(res);
    },
    reasoning(text) {
      if (!text) return;
      sentReasoning += text;
      write({ reasoning_content: text });
    },
    content(text) {
      if (!text) return;
      sentContent += text;
      write({ content: text });
    },
    finish(out) {
      if (finished) return;
      const reasoningTail = tailOf(out.reasoning, sentReasoning);
      if (reasoningTail) write({ reasoning_content: reasoningTail });
      if (out.toolCalls) {
        out.toolCalls.forEach((call, index) => {
          write({ tool_calls: [{ index, id: call.id, type: 'function', function: call.function }] });
        });
      } else {
        const contentTail = tailOf(out.text, sentContent);
        if (contentTail) write({ content: contentTail });
      }
      write({}, out.finishReason);
      if (includeUsage) {
        res.write(`data: ${JSON.stringify({ ...base, choices: [], usage: out.usage })}\n\n`);
      }
      res.write('data: [DONE]\n\n');
      finished = true;
      res.end();
    },
  };
}

export function createTextStream(res, { id, created, model }) {
  const base = { id, object: 'text_completion', created, model, system_fingerprint: SYSTEM_FINGERPRINT };
  let sentContent = '';
  let finished = false;
  const write = (payload) => {
    if (finished) return;
    res.write(`data: ${JSON.stringify(payload)}\n\n`);
  };

  return {
    aborted() {
      return aborted(res);
    },
    reasoning() {},
    content(text) {
      if (!text) return;
      sentContent += text;
      write({ ...base, choices: [{ text, index: 0, logprobs: null, finish_reason: null }] });
    },
    finish(out) {
      if (finished) return;
      const tail = tailOf(out.text, sentContent);
      if (tail) write({ ...base, choices: [{ text: tail, index: 0, logprobs: null, finish_reason: null }] });
      write({ ...base, choices: [{ text: '', index: 0, logprobs: null, finish_reason: out.finishReason }], usage: out.usage });
      res.write('data: [DONE]\n\n');
      finished = true;
      res.end();
    },
  };
}

export function createResponsesStream(res, { id, createdAt, model, buildPayload }) {
  let sequence = 0;
  let finished = false;
  const reasoningId = `${REASONING_ID_PREFIX}${randomId(ITEM_ID_BYTES)}`;
  const messageId = `${MESSAGE_ID_PREFIX}${randomId(ITEM_ID_BYTES)}`;
  let reasoningStarted = false;
  let messageStarted = false;
  let sentReasoning = '';
  let sentContent = '';
  const send = (type, data) => {
    if (finished) return;
    res.write(`event: ${type}\ndata: ${JSON.stringify({ type, sequence_number: sequence++, ...data })}\n\n`);
  };
  const reasoningIndex = () => 0;
  const messageIndex = () => (reasoningStarted ? 1 : 0);
  const ensureMessage = () => {
    if (messageStarted) return;
    messageStarted = true;
    send('response.output_item.added', { output_index: messageIndex(), item: { id: messageId, type: 'message', status: 'in_progress', role: 'assistant', content: [] } });
  };

  send('response.created', { response: { id, object: 'response', created_at: createdAt, status: 'in_progress', model, output: [] } });

  return {
    aborted() {
      return aborted(res);
    },
    reasoning(text) {
      if (!text) return;
      if (!reasoningStarted) {
        reasoningStarted = true;
        send('response.output_item.added', { output_index: reasoningIndex(), item: { id: reasoningId, type: 'reasoning', summary: [] } });
        send('response.reasoning_summary_part.added', { item_id: reasoningId, output_index: reasoningIndex(), summary_index: 0, part: { type: 'summary_text', text: '' } });
      }
      sentReasoning += text;
      send('response.reasoning_summary_text.delta', { item_id: reasoningId, output_index: reasoningIndex(), summary_index: 0, delta: text });
    },
    content(text) {
      if (!text) return;
      ensureMessage();
      sentContent += text;
      send('response.output_text.delta', { item_id: messageId, output_index: messageIndex(), content_index: 0, delta: text });
    },
    finish(out) {
      if (finished) return;
      const payload = buildPayload(out, id, createdAt, { reasoningId, messageId });
      const output = Array.isArray(payload.output) ? payload.output : [];
      const reasoningItem = output.find((item) => item.type === 'reasoning');
      let offset = 0;
      if (reasoningItem) {
        if (!reasoningStarted) {
          send('response.output_item.added', { output_index: offset, item: { id: reasoningId, type: 'reasoning', summary: [] } });
          reasoningStarted = true;
        }
        const reasoningText = String(out.reasoning ?? '');
        send('response.reasoning_summary_text.done', { item_id: reasoningId, output_index: offset, summary_index: 0, text: reasoningText });
        send('response.reasoning_summary_part.done', { item_id: reasoningId, output_index: offset, summary_index: 0, part: { type: 'summary_text', text: reasoningText } });
        send('response.output_item.done', { output_index: offset, item: reasoningItem });
        offset += 1;
      }
      if (out.toolCalls) {
        for (const item of output) {
          if (item.type !== 'function_call') continue;
          send('response.output_item.added', { output_index: offset, item: { ...item, status: 'in_progress' } });
          send('response.output_item.done', { output_index: offset, item });
          offset += 1;
        }
      } else {
        const messageItem = output.find((item) => item.type === 'message');
        if (messageItem) {
          if (!messageStarted) {
            messageStarted = true;
            send('response.output_item.added', { output_index: offset, item: { id: messageId, type: 'message', status: 'in_progress', role: 'assistant', content: [] } });
          }
          const fullText = String(out.text ?? '');
          if (sentContent || fullText) {
            send('response.output_text.done', { item_id: messageId, output_index: offset, content_index: 0, text: fullText });
          }
          send('response.output_item.done', { output_index: offset, item: messageItem });
          offset += 1;
        }
      }
      send(payload.status === 'incomplete' ? 'response.incomplete' : 'response.completed', { response: payload });
      finished = true;
      res.end();
    },
  };
}
