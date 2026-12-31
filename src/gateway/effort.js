export const EFFORT_LEVELS = Object.freeze(['low', 'medium', 'high', 'max']);

const EFFORT_MAP = Object.freeze({
  none: 'low',
  off: 'low',
  disabled: 'low',
  minimal: 'low',
  low: 'low',
  light: 'low',
  medium: 'medium',
  med: 'medium',
  moderate: 'medium',
  normal: 'medium',
  high: 'high',
  on: 'high',
  enabled: 'high',
  xhigh: 'max',
  extreme: 'max',
  max: 'max',
});

const DISABLED_WORD = /^(disabled|off|none|false|0)$/i;
const ENABLED_WORD = /^(enabled|on|true|1)$/i;
const BUDGET_LOW_LIMIT = 2048;
const BUDGET_MEDIUM_LIMIT = 8192;
const BUDGET_HIGH_LIMIT = 32768;

export function mapEffort(value) {
  if (value === undefined || value === null || value === '') return undefined;
  const key = String(value).toLowerCase();
  return EFFORT_MAP[key] ?? null;
}

export function nearestEffort(requested, supported = []) {
  const list = (Array.isArray(supported) ? supported : []).filter((level) => EFFORT_LEVELS.includes(level));
  if (!list.length) return requested;
  if (list.includes(requested)) return requested;
  const index = EFFORT_LEVELS.indexOf(requested);
  if (index < 0) return requested;
  const byOrder = (a, b) => EFFORT_LEVELS.indexOf(a) - EFFORT_LEVELS.indexOf(b);
  const higher = list.filter((level) => EFFORT_LEVELS.indexOf(level) >= index).sort(byOrder);
  if (higher.length) return higher[0];
  return list.slice().sort(byOrder).pop();
}

function budgetToEffort(tokens) {
  const amount = Number(tokens);
  if (!Number.isFinite(amount) || amount <= 0) return undefined;
  if (amount < BUDGET_LOW_LIMIT) return 'low';
  if (amount < BUDGET_MEDIUM_LIMIT) return 'medium';
  if (amount < BUDGET_HIGH_LIMIT) return 'high';
  return 'max';
}

export function effortFromThinking(value) {
  if (value === undefined || value === null || value === '') return undefined;
  if (value === false) return 'low';
  if (value === true) return 'high';
  if (typeof value === 'number') return budgetToEffort(value);
  if (typeof value === 'string') return mapEffort(value) ?? undefined;
  if (typeof value !== 'object') return undefined;
  const type = value.type ?? value.mode ?? value.state;
  if (typeof type === 'string' && DISABLED_WORD.test(type)) return 'low';
  if (typeof type === 'string' && ENABLED_WORD.test(type)) {
    return budgetToEffort(value.budget_tokens ?? value.budget ?? value.max_tokens) ?? 'high';
  }
  if (value.enabled === false) return 'low';
  if (value.enabled === true) {
    return budgetToEffort(value.budget_tokens ?? value.max_tokens) ?? 'high';
  }
  const budget = budgetToEffort(value.budget_tokens ?? value.max_tokens);
  if (budget) return budget;
  const effort = value.effort ?? value.level;
  if (effort !== undefined) return mapEffort(effort) ?? undefined;
  return undefined;
}

export function rawEffort(body = {}, rp = {}) {
  const reasoning = body.reasoning;
  return body.reasoning_effort ?? (reasoning && typeof reasoning === 'object' ? reasoning.effort : reasoning) ?? rp.effort;
}

export function resolveEffort(body = {}, rp = {}) {
  const mapped = mapEffort(rawEffort(body, rp));
  if (mapped) return mapped;
  return effortFromThinking(body.thinking) ?? effortFromThinking(body.reasoning) ?? undefined;
}
