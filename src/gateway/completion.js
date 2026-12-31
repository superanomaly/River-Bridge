import { mapEffort, rawEffort, resolveEffort } from './effort.js';
import { createDeltaEmitter } from './delta-stream.js';
import { httpError } from './http.js';
import { buildPrompt, normalizeToolChoice, normalizeTools, parseToolCalls } from './prompt.js';
import { trimMessages, truncateToTokens, usageFrom, safeLiveContentChars } from './tokens.js';

const DEFAULT_DIALECT = 'chat';
const TOOL_SCHEMA_REQUIRED_DIALECTS = new Set(['chat', 'completions']);
const TOOL_CALL_STATUS = Object.freeze({ required: 'required' });
const ANONYMOUS_USER = 'anonymous';
const FALLBACK_MODEL_LABEL = 'river-pilot';

function invalid(message, param) {
  return httpError(message, { statusCode: 400, kind: 'invalid_request', param });
}

function parseEffort(body, rp) {
  const explicitRaw = rawEffort(body, rp);
  if (explicitRaw !== undefined && explicitRaw !== null && explicitRaw !== '' && mapEffort(explicitRaw) === null) {
    throw invalid(`nilai reasoning_effort tidak dikenal: ${String(explicitRaw)}`, 'reasoning_effort');
  }
  return resolveEffort(body, rp);
}

function readMaxTokens({ body, rp, settings }) {
  const raw = body.max_completion_tokens ?? body.max_tokens ?? body.max_output_tokens ?? rp.max_tokens ?? rp.maxOutputTokens ?? settings.defaultMaxTokens;
  const amount = Number(raw);
  if (raw !== undefined && raw !== null && raw !== 0 && (!Number.isFinite(amount) || amount < 0 || !Number.isInteger(amount))) {
    throw invalid('max_tokens harus bilangan bulat >= 0', 'max_tokens');
  }
  return Number.isInteger(amount) && amount > 0 ? amount : 0;
}

function readContextWindow({ body, rp }) {
  const raw = body.context_window ?? body.contextWindow ?? body.max_context_tokens ?? rp.contextWindow ?? rp.context_window;
  const amount = Number(raw);
  if (raw !== undefined && raw !== null && raw !== 0 && (!Number.isFinite(amount) || amount < 0 || !Number.isInteger(amount))) {
    throw invalid('context_window harus bilangan bulat >= 0', 'context_window');
  }
  return Number.isInteger(amount) && amount > 0 ? amount : 0;
}

function readTools(body, dialect) {
  let tools = normalizeTools(body);
  const toolChoice = normalizeToolChoice(body);
  if (TOOL_SCHEMA_REQUIRED_DIALECTS.has(dialect) && Array.isArray(body.tools) && body.tools.length && !tools.length) {
    throw invalid('field "tools" tidak memuat definisi fungsi yang valid (butuh type:"function" + name/parameters)', 'tools');
  }
  if (toolChoice === 'none') tools = [];
  if (toolChoice && typeof toolChoice === 'object' && toolChoice.name && !tools.some((tool) => tool.name === toolChoice.name)) {
    throw invalid(`tool_choice menunjuk alat tidak dikenal: ${toolChoice.name}`, 'tool_choice');
  }
  return { tools, toolChoice };
}

function requiresToolCall(toolChoice) {
  return toolChoice === TOOL_CALL_STATUS.required || Boolean(toolChoice && typeof toolChoice === 'object');
}

function toolReminder(toolChoice) {
  const wanted = typeof toolChoice === 'object' ? toolChoice.name : null;
  if (wanted) return `Panggil alat "${wanted}" sekarang. Balas HANYA dengan JSON satu baris: {"tool_calls":[{"name":"${wanted}","arguments":{...}}]}`;
  return 'Anda wajib memanggil minimal satu alat sekarang. Balas HANYA dengan JSON satu baris: {"tool_calls":[{"name":"<nama>","arguments":{...}}]}';
}

export function needsYouText(question, approval) {
  const parts = [];
  if (question) parts.push(`Thread River Pilot menunggu jawaban: ${question.question ?? question.title ?? JSON.stringify(question)}`);
  if (approval) parts.push(`Thread River Pilot meminta izin tool call: ${approval.title ?? approval.name ?? approval.tool ?? approval.request ?? JSON.stringify(approval)}`);
  if (!parts.length) parts.push('Thread River Pilot membutuhkan keputusan Anda (Needs you).');
  return parts.join('\n');
}

export function createCompletionService({ settings, threads, conversation, router, clock = () => Date.now() }) {
  async function enforceToolChoice({ toolCalls, toolChoice, tools, result, context }) {
    if (!requiresToolCall(toolChoice) || !tools.length || toolCalls || result.outcome === 'needs_you') return toolCalls;
    const retry = await conversation.converse({
      prompt: toolReminder(toolChoice),
      route: context.route,
      cwd: context.cwd,
      worktree: context.worktree,
      branch: context.branch,
      flags: context.flags,
      threadHint: result.threadId,
      user: context.user,
      conversationId: context.conversationId,
      timeoutSecs: context.timeoutSecs,
      contextWindow: 0,
      onDelta: context.onDelta,
    });
    context.result = retry;
    const calls = parseToolCalls(retry.reply, tools.map((tool) => tool.name));
    if (!calls) {
      throw httpError('model tidak memanggil alat yang diwajibkan tool_choice', {
        statusCode: 422,
        kind: 'invalid_request',
        code: 'tool_call_required',
        param: 'tool_choice',
        rpInfo: { thread_id: retry.threadId },
      });
    }
    return calls;
  }

  async function run({ body = {}, rp = {}, messages, modelInput, dialect = DEFAULT_DIALECT, onDelta = null }) {
    const effortRequested = parseEffort(body, rp);
    const route = await router.resolveRoute(modelInput, effortRequested);
    const maxTokens = readMaxTokens({ body, rp, settings });
    const requestedContextWindow = readContextWindow({ body, rp });
    const contextWindow = requestedContextWindow || settings.defaultContextWindow || route.modelContextWindow || 0;
    const { tools, toolChoice } = readTools(body, dialect);
    const mustCall = requiresToolCall(toolChoice);
    const emit = typeof onDelta === 'function'
      ? createDeltaEmitter({
          onDelta,
          guardToolCall: tools.length > 0,
          holdAlways: mustCall,
          maxContentChars: safeLiveContentChars(maxTokens),
        }).emit
      : null;

    const promptBudget = contextWindow > 0 ? Math.max(1, contextWindow - maxTokens) : 0;
    const budgetMessages = promptBudget > 0 ? trimMessages(messages, promptBudget) : messages;
    const prompt = buildPrompt(budgetMessages, { includeSystem: true, tools, toolChoice, maxOutputTokens: maxTokens });
    if (!prompt.trim()) throw invalid('tidak ada pesan pengguna', 'messages');

    const threadHint = body.thread_id || body.thread || rp.thread || '';
    await threads.assertThreadAllowed(threadHint ? String(threadHint) : '');
    const cwd = threads.assertCwdAllowed(rp.cwd);
    const { branch, worktree, flags } = threads.assertOverrides({ branch: rp.branch, worktree: rp.worktree, flags: rp.flags });
    const user = body.user && String(body.user) !== ANONYMOUS_USER ? String(body.user) : '';
    const conversationId = body.conversation_id || body.conversationId || rp.conversation || '';
    const timeoutSecs = body.timeout ?? rp.timeout ?? undefined;
    const startedAt = new Date(clock()).toISOString();
    const startedClock = clock();

    const context = {
      route,
      cwd,
      worktree,
      branch,
      flags,
      threadHint: threadHint ? String(threadHint) : '',
      user,
      conversationId: conversationId ? String(conversationId) : '',
      timeoutSecs,
      contextWindow,
      onDelta: emit,
    };
    let result = await conversation.converse({ prompt, ...context });

    const toolNames = tools.map((tool) => tool.name);
    let toolCalls = tools.length ? parseToolCalls(result.reply, toolNames) : null;
    toolCalls = await enforceToolChoice({ toolCalls, toolChoice, tools, result, context });
    result = context.result ?? result;
    if (toolCalls && toolChoice && typeof toolChoice === 'object' && toolChoice.name) {
      toolCalls = toolCalls.filter((call) => call.function.name === toolChoice.name);
      if (!toolCalls.length) toolCalls = null;
    }

    const durationMs = clock() - startedClock;
    let text = result.reply || (result.outcome === 'needs_you' ? needsYouText(result.question, result.approval) : '');
    let truncated = false;
    if (toolCalls) {
      text = '';
    } else if (maxTokens > 0 && text) {
      const cut = truncateToTokens(text, maxTokens);
      text = cut.text;
      truncated = cut.truncated;
    }
    const streamed = !context.result && result.transcript && result.transcript.polls > 0 ? result.transcript.reasoning : null;
    const reasoningText = streamed !== null ? streamed : await conversation.measureReasoning(result.threadId, startedAt);
    const usage = usageFrom({ prompt, reply: result.reply || text, reasoning: reasoningText });
    const finishReason = toolCalls ? 'tool_calls' : truncated ? 'length' : 'stop';
    const effectiveEffort = route.effort ?? settings.defaultEffort ?? null;
    return {
      prompt,
      result,
      toolCalls,
      text,
      truncated,
      reasoning: reasoningText,
      usage,
      finishReason,
      durationMs,
      effort: effectiveEffort,
      model: modelInput || route.model || FALLBACK_MODEL_LABEL,
      requestModel: route.model,
      body,
      user,
      conversationId,
      startIso: startedAt,
      contextWindowTokens: contextWindow,
      maxTokens,
      tools,
    };
  }

  return { run };
}
