import { openaiError, sendJson, httpError, errorType, readBody, parseJsonSafe, beginSse, startHeartbeat, sseError } from './http.js';
import { randomId } from './ids.js';
import { recordUsage } from './usage-record.js';
import { buildChatCompletion, buildTextCompletion, inputToMessages, responsePayload } from './payloads.js';
import { createChatStream, createTextStream, createResponsesStream } from './sse.js';

const SERVICE_NAME = 'river-cli-api gateway';
const HEALTH_ENDPOINTS = Object.freeze(['/v1/chat/completions', '/v1/responses', '/v1/completions', '/v1/models', '/v1/usage', '/v1/threads']);
const CORS_ALLOW_HEADERS = 'authorization, content-type, x-rp-thread, x-conversation-id';
const CORS_ALLOW_METHODS = 'GET, POST, OPTIONS';
const CORS_MAX_AGE = '600';
const REF_BYTES = 6;
const ID_BYTES = 12;
const MS_PER_SECOND = 1000;
const FALLBACK_MODEL = 'river-pilot';

function withHeaderHints(req, body) {
  const thread = req.headers['x-rp-thread'];
  const conversation = req.headers['x-conversation-id'];
  if (thread && !body.thread_id && !body.thread) body.thread_id = String(Array.isArray(thread) ? thread[0] : thread);
  if (conversation && !body.conversation_id && !body.conversationId) body.conversation_id = String(Array.isArray(conversation) ? conversation[0] : conversation);
  return body;
}

function objectOrEmpty(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

export function createRequestHandler(app) {
  const { settings, harness, threadMap, usageLog, clock } = app;
  let inFlight = 0;

  async function readJsonBody(req, res) {
    let raw;
    try {
      raw = await readBody(req);
    } catch (error) {
      openaiError(res, error.statusCode ?? 400, error.message, 'invalid_request_error', error.code ?? null);
      return null;
    }
    const parsed = parseJsonSafe(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      openaiError(res, 400, 'body harus JSON yang valid');
      return null;
    }
    return parsed;
  }

  function record(out, { id, stream, kind }) {
    const recorded = recordUsage({ usageLog, settings, clock }, out, { id, stream, kind });
    if (!recorded.ok) app.warn(`gagal mencatat usage ${id}: ${recorded.error?.message ?? recorded.error}`);
  }

  function respondHealth(req, res, corsHeaders) {
    if (!app.authorized(req)) return sendJson(res, 200, { status: 'ok', service: SERVICE_NAME }, corsHeaders);
    return sendJson(
      res,
      200,
      {
        status: 'ok',
        service: SERVICE_NAME,
        thread: settings.thread,
        thread_mode: settings.threadMode,
        auth: settings.noAuth ? 'none' : 'bearer',
        endpoints: HEALTH_ENDPOINTS,
      },
      corsHeaders,
    );
  }

  async function respondModels(res, pathname, corsHeaders) {
    if (pathname === '/v1/models') {
      return sendJson(res, 200, { object: 'list', data: await app.router.listModels() }, corsHeaders);
    }
    let wanted;
    try {
      wanted = decodeURIComponent(pathname.slice('/v1/models/'.length));
    } catch {
      return openaiError(res, 400, 'encoding nama model tidak valid');
    }
    const found = (await app.router.listModels()).find((entry) => entry.id === wanted);
    if (!found) return openaiError(res, 404, `model tidak ditemukan: ${wanted}`, 'invalid_request_error', 'model_not_found', 'model');
    return sendJson(res, 200, found, corsHeaders);
  }

  async function respondThreads(res, corsHeaders) {
    const list = await harness.threadList({});
    if (!list || !list.ok) {
      throw httpError(list?.stderr?.trim() || 'daftar thread tidak tersedia dari River Pilot', { statusCode: 502, kind: 'upstream' });
    }
    return sendJson(res, 200, { object: 'list', data: Array.isArray(list.json) ? list.json : [], map: threadMap.snapshot() }, corsHeaders);
  }

  function initialModelOf(input) {
    return input.modelInput || settings.defaultModel || FALLBACK_MODEL;
  }

  function deltaWriter(session) {
    return (event) => {
      if (session.aborted()) return;
      if (event.type === 'reasoning') session.reasoning(event.text);
      else session.content(event.text);
    };
  }

  async function streamOut(res, produce) {
    beginSse(res);
    const timer = startHeartbeat(res);
    try {
      await produce();
    } catch (error) {
      let safe = error;
      if (error?.kind === 'upstream') {
        const ref = randomId(REF_BYTES);
        app.recordError(error, ref);
        safe = { message: `River Pilot gagal memproses permintaan (ref ${ref})`, kind: error.kind, code: error.code ?? null, param: error.param ?? null };
      }
      sseError(res, safe);
    } finally {
      clearInterval(timer);
    }
  }

  async function handleChatCompletions(req, res) {
    const parsed = await readJsonBody(req, res);
    if (!parsed) return;
    const body = withHeaderHints(req, parsed);
    const messages = Array.isArray(body.messages) ? body.messages : null;
    if (!messages) return openaiError(res, 400, 'field "messages" wajib berupa array');
    const input = { body, rp: objectOrEmpty(body.rp), messages, modelInput: typeof body.model === 'string' ? body.model.trim() : '', dialect: 'chat' };

    if (!body.stream) {
      const out = await app.completion.run(input);
      const completion = buildChatCompletion(out, { id: `chatcmpl-rp-${randomId(ID_BYTES)}`, created: Math.floor(clock() / MS_PER_SECOND) });
      record(out, { id: completion.id, stream: false, kind: 'chat.completions' });
      return sendJson(res, 200, completion);
    }
    return streamOut(res, async () => {
      const id = `chatcmpl-rp-${randomId(ID_BYTES)}`;
      const created = Math.floor(clock() / MS_PER_SECOND);
      const session = createChatStream(res, { id, created, model: initialModelOf(input), includeUsage: Boolean(body.stream_options?.include_usage) });
      const out = await app.completion.run({ ...input, onDelta: deltaWriter(session) });
      if (session.aborted()) return;
      record(out, { id, stream: true, kind: 'chat.completions' });
      session.finish(out);
    });
  }

  async function handleCompletions(req, res) {
    const parsed = await readJsonBody(req, res);
    if (!parsed) return;
    const body = withHeaderHints(req, parsed);
    const prompt = typeof body.prompt === 'string' ? body.prompt : Array.isArray(body.prompt) ? body.prompt.join('\n') : '';
    if (!prompt.trim()) return openaiError(res, 400, 'field "prompt" wajib diisi');
    const input = {
      body,
      rp: objectOrEmpty(body.rp),
      messages: [{ role: 'user', content: prompt }],
      modelInput: typeof body.model === 'string' ? body.model.trim() : '',
      dialect: 'completions',
    };

    if (!body.stream) {
      const out = await app.completion.run(input);
      const id = `cmpl-rp-${randomId(ID_BYTES)}`;
      record(out, { id, stream: false, kind: 'completions' });
      return sendJson(res, 200, buildTextCompletion(out, { id, created: Math.floor(clock() / MS_PER_SECOND) }));
    }
    return streamOut(res, async () => {
      const id = `cmpl-rp-${randomId(ID_BYTES)}`;
      const created = Math.floor(clock() / MS_PER_SECOND);
      const session = createTextStream(res, { id, created, model: initialModelOf(input) });
      const out = await app.completion.run({ ...input, onDelta: deltaWriter(session) });
      if (session.aborted()) return;
      record(out, { id, stream: true, kind: 'completions' });
      session.finish(out);
    });
  }

  async function handleResponses(req, res) {
    const parsed = await readJsonBody(req, res);
    if (!parsed) return;
    const body = withHeaderHints(req, parsed);
    const input = {
      body,
      rp: objectOrEmpty(body.rp),
      messages: inputToMessages(body.input ?? body.messages, body.instructions),
      modelInput: typeof body.model === 'string' ? body.model.trim() : '',
      dialect: 'responses',
    };

    if (!body.stream) {
      const out = await app.completion.run(input);
      const id = `resp_${randomId(ID_BYTES)}`;
      const payload = responsePayload(out, id, Math.floor(clock() / MS_PER_SECOND));
      record(out, { id, stream: false, kind: 'responses' });
      return sendJson(res, 200, payload);
    }
    return streamOut(res, async () => {
      const id = `resp_${randomId(ID_BYTES)}`;
      const createdAt = Math.floor(clock() / MS_PER_SECOND);
      const session = createResponsesStream(res, { id, createdAt, model: initialModelOf(input), buildPayload: responsePayload });
      const out = await app.completion.run({ ...input, onDelta: deltaWriter(session) });
      if (session.aborted()) return;
      record(out, { id, stream: true, kind: 'responses' });
      session.finish(out);
    });
  }

  async function route(req, res, url, pathname, corsHeaders) {
    const method = req.method;
    if (method === 'GET' && (pathname === '/v1/models' || pathname.startsWith('/v1/models/'))) return respondModels(res, pathname, corsHeaders);
    if (method === 'GET' && pathname === '/v1/usage') return sendJson(res, 200, { object: 'usage.summary', ...usageLog.summary() }, corsHeaders);
    if (method === 'GET' && pathname === '/v1/threads') return respondThreads(res, corsHeaders);
    if (method === 'POST' && pathname === '/v1/chat/completions') return handleChatCompletions(req, res);
    if (method === 'POST' && pathname === '/v1/responses') return handleResponses(req, res);
    if (method === 'POST' && pathname === '/v1/completions') return handleCompletions(req, res);
    return openaiError(res, 404, `rute tidak dikenal: ${method} ${url.pathname}`);
  }

  function respondError(res, error, tag) {
    const status = error.statusCode ?? 500;
    let message = error.message ?? 'kesalahan internal';
    if (error.kind === 'upstream') {
      app.recordError(error, tag);
      message = `River Pilot gagal memproses permintaan (ref ${tag})`;
    }
    const body = { error: { message, type: errorType(error.kind), param: error.param ?? null, code: error.code ?? null }, x_river_pilot: { ...(error.rpInfo ?? {}), ref: tag } };
    if (!res.headersSent) return sendJson(res, status, body);
    try {
      res.write(`data: ${JSON.stringify({ error: body.error })}\n\n`);
      res.write('data: [DONE]\n\n');
      res.end();
    } catch (writeError) {
      app.recordError(writeError, tag);
    }
  }

  return async function handle(req, res) {
    const tag = randomId(REF_BYTES);
    let counted = false;
    const release = () => {
      if (!counted) return;
      counted = false;
      inFlight -= 1;
    };
    res.on('close', release);
    res.on('finish', release);
    try {
      const url = new URL(req.url, 'http://localhost');
      const pathname = url.pathname.replace(/\/+$/, '') || '/';

      if (!app.hostAllowed(req)) return openaiError(res, 403, 'Host tidak diizinkan', 'invalid_request_error', 'forbidden_host');
      const origin = req.headers.origin;
      const originCheck = app.originAllowed(origin);
      if (!originCheck.ok) return openaiError(res, 403, 'Origin tidak diizinkan', 'invalid_request_error', 'forbidden_origin');
      const corsHeaders = {};
      if (origin !== undefined) {
        corsHeaders['access-control-allow-origin'] = settings.allowedOrigins.includes('*') ? '*' : originCheck.echo ?? String(origin);
        corsHeaders.vary = 'Origin';
      }

      if (req.method === 'OPTIONS') {
        res.writeHead(204, {
          ...corsHeaders,
          'access-control-allow-headers': CORS_ALLOW_HEADERS,
          'access-control-allow-methods': CORS_ALLOW_METHODS,
          'access-control-max-age': CORS_MAX_AGE,
        });
        return res.end();
      }
      if (req.method === 'GET' && (pathname === '/health' || pathname === '/v1/health')) return respondHealth(req, res, corsHeaders);
      if (!pathname.startsWith('/v1/')) return openaiError(res, 404, `rute tidak dikenal: ${req.method} ${url.pathname}`);
      if (!app.authorized(req)) {
        res.setHeader('www-authenticate', 'Bearer realm="rp-gateway"');
        return openaiError(res, 401, 'kunci API salah atau tidak ada', 'authentication_error', 'invalid_api_key');
      }
      if (req.method === 'POST') {
        const contentType = String(req.headers['content-type'] ?? '').toLowerCase();
        if (!contentType.startsWith('application/json')) {
          return openaiError(res, 415, 'content-type harus application/json', 'invalid_request_error', 'unsupported_media_type');
        }
      }
      const limitCheck = app.rateLimiter.check(app.clientKeyFor(req));
      if (!limitCheck.ok) {
        res.setHeader('retry-after', String(limitCheck.retryAfter));
        return openaiError(res, 429, 'terlalu banyak permintaan; coba lagi nanti', 'rate_limit_error', 'rate_limit_exceeded');
      }
      if (inFlight >= settings.maxConcurrent) {
        res.setHeader('retry-after', '1');
        return openaiError(res, 429, 'server sibuk; coba lagi nanti', 'rate_limit_error', 'too_many_concurrent_requests');
      }
      inFlight += 1;
      counted = true;
      for (const [key, value] of Object.entries(corsHeaders)) res.setHeader(key, value);
      return await route(req, res, url, pathname, corsHeaders);
    } catch (error) {
      return respondError(res, error, tag);
    }
  };
}
