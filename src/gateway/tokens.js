import { contentText } from './prompt.js';

const CHARS_PER_TOKEN = 4;
const MESSAGE_OVERHEAD_TOKENS = 4;
const LAST_MESSAGE_RESERVE_TOKENS = 24;
const MIN_TRIM_TOKENS = 4;
const BOUNDARY_RATIO = 0.6;
const SYSTEM_TRIM_MARKER = '\n[system truncated]';
const USER_TRIM_MARKER = '\n[truncated]';

export function safeLiveContentChars(maxTokens) {
  const limit = Number(maxTokens);
  if (!Number.isFinite(limit) || limit <= 0) return Number.POSITIVE_INFINITY;
  return Math.floor(limit * CHARS_PER_TOKEN * BOUNDARY_RATIO);
}

export function estimateTokens(text) {
  const string = String(text ?? '');
  if (!string) return 0;
  return Math.max(1, Math.ceil(string.length / CHARS_PER_TOKEN));
}

export function truncateToTokens(text, maxTokens) {
  const string = String(text ?? '');
  const limit = Math.max(1, Number(maxTokens) || 0) * CHARS_PER_TOKEN;
  if (!string) return { text: '', truncated: false };
  if (string.length <= limit) return { text: string, truncated: false };
  let cutLength = limit;
  const lastCode = string.charCodeAt(cutLength - 1);
  if (lastCode >= 0xd800 && lastCode <= 0xdbff) cutLength -= 1;
  let cut = string.slice(0, cutLength);
  const newline = cut.lastIndexOf('\n');
  const space = cut.lastIndexOf(' ');
  if (newline > limit * BOUNDARY_RATIO) cut = cut.slice(0, newline);
  else if (space > limit * BOUNDARY_RATIO) cut = cut.slice(0, space);
  return { text: cut, truncated: true };
}

function messageCost(message) {
  const toolCalls = message.tool_calls ? estimateTokens(JSON.stringify(message.tool_calls)) : 0;
  return estimateTokens(contentText(message.content)) + toolCalls + MESSAGE_OVERHEAD_TOKENS;
}

function isSystemMessage(message) {
  return message.role === 'system' || message.role === 'developer';
}

function trimSystemMessages(system, budget) {
  const out = [];
  let used = 0;
  for (const message of system) {
    const cost = messageCost(message);
    if (used + cost <= budget) {
      out.push(message);
      used += cost;
      continue;
    }
    const room = Math.max(0, budget - used - MESSAGE_OVERHEAD_TOKENS);
    if (room > MIN_TRIM_TOKENS) {
      const cut = truncateToTokens(contentText(message.content), room);
      const trimmed = { ...message, content: `${cut.text}${SYSTEM_TRIM_MARKER}` };
      out.push(trimmed);
      used += messageCost(trimmed);
    }
  }
  return { messages: out, used };
}

function trimConversation(rest, budget, startUsed) {
  let used = startUsed;
  const kept = [];
  for (let i = rest.length - 1; i >= 0; i--) {
    const message = rest[i];
    const cost = messageCost(message);
    if (kept.length === 0) {
      const room = Math.max(MIN_TRIM_TOKENS, budget - used - MESSAGE_OVERHEAD_TOKENS);
      if (cost > room) {
        const cut = truncateToTokens(contentText(message.content), room);
        const trimmed = { ...message, content: `${cut.text}${USER_TRIM_MARKER}` };
        kept.unshift(trimmed);
        used += messageCost(trimmed);
      } else {
        kept.unshift(message);
        used += cost;
      }
      continue;
    }
    if (used + cost > budget) break;
    used += cost;
    kept.unshift(message);
  }
  return kept;
}

export function trimMessages(messages = [], maxPromptTokens = 0) {
  const budget = Number(maxPromptTokens) || 0;
  if (budget <= 0 || !Array.isArray(messages)) return messages;
  const system = messages.filter((m) => m && isSystemMessage(m));
  const rest = messages.filter((m) => m && !isSystemMessage(m));
  const systemBudget = Math.max(0, budget - (rest.length ? LAST_MESSAGE_RESERVE_TOKENS : 0));
  const trimmedSystem = trimSystemMessages(system, systemBudget);
  const kept = trimConversation(rest, budget, trimmedSystem.used);
  return [...trimmedSystem.messages, ...kept];
}

export function usageFrom({ prompt, reply, reasoning = '' }) {
  const promptTokens = estimateTokens(prompt);
  const replyTokens = estimateTokens(reply);
  const reasoningTokens = estimateTokens(reasoning);
  const completionTokens = replyTokens + reasoningTokens;
  return {
    prompt_tokens: promptTokens,
    completion_tokens: completionTokens,
    total_tokens: promptTokens + completionTokens,
    prompt_tokens_details: { cached_tokens: 0 },
    completion_tokens_details: { reasoning_tokens: reasoningTokens },
    estimated: true,
  };
}
