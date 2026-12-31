import http from 'node:http';
import { statePath } from '../config.js';
import { createSettings } from './settings.js';
import { ThreadMap } from './thread-map.js';
import { UsageLog } from './usage-log.js';
import { createLockTable } from './locks.js';
import { createModelRouter } from './routing.js';
import { createThreadService } from './threads.js';
import { createConversationService } from './conversation.js';
import { createCompletionService } from './completion.js';
import { createAuthorizer, createHostPolicy, createOriginPolicy, clientKeyFor } from './security.js';
import { createRateLimiter } from './rate-limit.js';
import { createRequestHandler } from './routes.js';

const MAX_RECORDED_ERRORS = 50;
const MAX_ERROR_MESSAGE_CHARS = 2000;

export function createGatewayServer({
  harness,
  config = {},
  apiKey = '',
  allowNoAuth = false,
  defaultTimeoutSecs = null,
  threadMapFile = null,
  usageLogFile = null,
  clock = () => Date.now(),
} = {}) {
  if (!apiKey && !allowNoAuth) {
    throw Object.assign(new Error('kunci API wajib diisi (atur gatewayApiKey / GATEWAY_API_KEY) atau jalankan dengan allowNoAuth eksplisit'), {
      code: 'api_key_required',
    });
  }
  const settings = createSettings(config, { apiKey, allowNoAuth, defaultTimeoutSecs });
  const errors = [];
  const recordError = (error, ref) => {
    errors.push({ at: new Date(clock()).toISOString(), ref, message: String(error?.message ?? error).slice(0, MAX_ERROR_MESSAGE_CHARS) });
    if (errors.length > MAX_RECORDED_ERRORS) errors.shift();
  };
  const warn = (message) => recordError(message, 'warn');
  const threadMap = new ThreadMap(threadMapFile || statePath('gateway-threads.json'), {
    onError: ({ action, error, file }) => warn(`threadMap ${action} ${file}: ${error?.message ?? error}`),
  });
  const usageLog = new UsageLog(usageLogFile || statePath('usage.jsonl'), {
    onError: ({ action, error, file }) => warn(`usageLog ${action} ${file}: ${error?.message ?? error}`),
  });
  const locks = createLockTable();
  const router = createModelRouter({ harness, settings, clock });
  const threads = createThreadService({ harness, settings, threadMap, warn });
  const conversation = createConversationService({ harness, settings, threadMap, threads, locks, clock, warn });
  const completion = createCompletionService({ settings, threads, conversation, router, clock });
  const app = {
    settings,
    harness,
    threadMap,
    usageLog,
    clock,
    recordError,
    warn,
    hostAllowed: createHostPolicy(settings.allowedHosts),
    originAllowed: createOriginPolicy(settings.allowedOrigins),
    authorized: createAuthorizer({ apiKey, noAuth: settings.noAuth }),
    clientKeyFor: (req) => clientKeyFor(req, { apiKey, noAuth: settings.noAuth }),
    rateLimiter: createRateLimiter({ limitPerMin: settings.rateLimitPerMin, clock }),
    router,
    threads,
    conversation,
    completion,
  };
  const server = http.createServer(createRequestHandler(app));
  server.usageLog = usageLog;
  server.threadMap = threadMap;
  server.gateway = settings;
  server.errors = errors;
  server.threadState = threads.threadState;
  return server;
}
