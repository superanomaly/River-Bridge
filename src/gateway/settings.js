const DEFAULT_THREAD_TITLE = 'OpenAI Gateway';
const DEFAULT_TIMEOUT_SECS = 300;
const DEFAULT_RATE_LIMIT_PER_MIN = 120;
const DEFAULT_MAX_CONCURRENT = 64;
const DEFAULT_STREAM_POLL_MS = 250;
const THREAD_MODES = Object.freeze(['per-request', 'per-user', 'shared']);

function stringList(value) {
  return Array.isArray(value) ? value.map(String) : [];
}

function positiveNumber(value, fallback) {
  const amount = Number(value);
  return Number.isFinite(amount) && amount > 0 ? amount : fallback;
}

function rateLimitOf(value) {
  const amount = Number(value);
  if (!Number.isFinite(amount)) return DEFAULT_RATE_LIMIT_PER_MIN;
  return Math.max(0, amount);
}

function pollIntervalOf(value) {
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount < 0) return DEFAULT_STREAM_POLL_MS;
  return Math.trunc(amount);
}

export function createSettings(config = {}, { apiKey = '', allowNoAuth = false, defaultTimeoutSecs = null } = {}) {
  return {
    thread: config.gatewayThread || DEFAULT_THREAD_TITLE,
    threadMode: THREAD_MODES.includes(config.gatewayThreadMode) ? config.gatewayThreadMode : 'per-request',
    placementAfter: config.gatewayThreadPlacement === undefined ? 'backlog' : config.gatewayThreadPlacement,
    cwd: config.gatewayCwd || '',
    allowedCwds: stringList(config.gatewayAllowedCwds),
    allowOverrides: Boolean(config.gatewayAllowOverrides),
    allowExternalThreads: Boolean(config.gatewayAllowExternalThreads),
    allowedOrigins: stringList(config.gatewayAllowedOrigins),
    allowedHosts: stringList(config.gatewayAllowedHosts).map((host) => host.toLowerCase()),
    worktree: Boolean(config.gatewayWorktree),
    flags: stringList(config.gatewayFlags),
    defaultModel: config.gatewayModel || config.defaultModel || '',
    defaultEffort: config.gatewayEffort || config.defaultEffort || '',
    defaultContextWindow: positiveNumber(config.gatewayContextWindow, 0),
    defaultMaxTokens: positiveNumber(config.gatewayMaxTokens, 0),
    timeoutSecs: positiveNumber(defaultTimeoutSecs ?? config.gatewayTimeoutSecs, DEFAULT_TIMEOUT_SECS),
    rateLimitPerMin: rateLimitOf(config.gatewayRateLimitPerMin),
    maxConcurrent: positiveNumber(config.gatewayMaxConcurrent, DEFAULT_MAX_CONCURRENT),
    streamPollMs: pollIntervalOf(config.gatewayStreamPollMs),
    usageLog: config.usageLog !== false,
    noAuth: Boolean(allowNoAuth && !apiKey),
  };
}
