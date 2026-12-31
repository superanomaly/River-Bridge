const JSON_CONTENT_TYPE = 'application/json; charset=utf-8';
const SSE_CONTENT_TYPE = 'text/event-stream; charset=utf-8';

export const MAX_BODY_BYTES = 10 * 1024 * 1024;
export const HARD_BODY_BYTES = 64 * 1024 * 1024;
export const HEARTBEAT_MS = 15_000;

const ERROR_TYPES = Object.freeze({
  upstream: 'upstream_error',
  timeout: 'timeout_error',
  invalid_request: 'invalid_request_error',
  authentication: 'authentication_error',
  rate_limit: 'rate_limit_error',
});

export function httpError(message, { statusCode = 500, kind = 'invalid_request', code = null, param = null, rpInfo = null } = {}) {
  const error = new Error(message);
  error.statusCode = statusCode;
  error.kind = kind;
  if (code !== null) error.code = code;
  if (param !== null) error.param = param;
  if (rpInfo !== null) error.rpInfo = rpInfo;
  return error;
}

export function errorType(kind) {
  return ERROR_TYPES[kind] ?? 'server_error';
}

export function sendJson(res, status, body, extraHeaders = {}) {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': JSON_CONTENT_TYPE,
    'content-length': Buffer.byteLength(text),
    ...extraHeaders,
  });
  res.end(text);
}

export function openaiError(res, status, message, type = 'invalid_request_error', code = null, param = null, extra = {}) {
  sendJson(res, status, { error: { message, type, param, code }, ...extra });
}

export function parseJsonSafe(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let tooLarge = false;
    let hardStopped = false;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > HARD_BODY_BYTES) {
        hardStopped = true;
        reject(httpError('body terlalu besar', { statusCode: 413, kind: 'invalid_request', code: 'request_too_large' }));
        req.destroy();
        return;
      }
      if (size > MAX_BODY_BYTES) {
        tooLarge = true;
        chunks.length = 0;
        return;
      }
      if (!tooLarge) chunks.push(chunk);
    });
    req.on('end', () => {
      if (hardStopped) return;
      if (tooLarge) {
        reject(httpError(`body melebihi batas ${MAX_BODY_BYTES} byte`, { statusCode: 413, kind: 'invalid_request', code: 'request_too_large' }));
        return;
      }
      resolve(Buffer.concat(chunks).toString('utf8'));
    });
    req.on('error', reject);
  });
}

export function beginSse(res) {
  res.writeHead(200, {
    'content-type': SSE_CONTENT_TYPE,
    'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
  });
  if (typeof res.flushHeaders === 'function') res.flushHeaders();
}

export function startHeartbeat(res, ms = HEARTBEAT_MS) {
  const timer = setInterval(() => {
    if (res.writableEnded || res.destroyed) return;
    res.write(': ping\n\n');
  }, ms);
  timer.unref?.();
  return timer;
}

export function sseError(res, error) {
  const payload = {
    error: {
      message: error?.message ?? 'kesalahan internal',
      type: errorType(error?.kind),
      code: error?.code ?? null,
      param: error?.param ?? null,
    },
  };
  try {
    res.write(`data: ${JSON.stringify(payload)}\n\n`);
    res.write('data: [DONE]\n\n');
    res.end();
  } catch {
    return false;
  }
  return true;
}
