import crypto from 'node:crypto';

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]', '0.0.0.0']);
const LOOPBACK_NAMES = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
const BEARER = /^Bearer\s+(.+)$/i;
const CLIENT_KEY_HASH_CHARS = 16;

export function isLoopbackHost(host) {
  return LOOPBACK_NAMES.has(String(host ?? '').trim().toLowerCase());
}

export function hostOnly(hostHeader) {
  if (!hostHeader) return '';
  let host = String(hostHeader).trim().toLowerCase();
  if (host.startsWith('[')) return host.slice(0, host.indexOf(']') + 1);
  const colon = host.lastIndexOf(':');
  if (colon > 0) host = host.slice(0, colon);
  return host;
}

export function createHostPolicy(allowedHosts = []) {
  const allowed = new Set((Array.isArray(allowedHosts) ? allowedHosts : []).map((host) => String(host).toLowerCase()));
  return function hostAllowed(req) {
    const host = hostOnly(req.headers.host);
    if (!host) return true;
    if (LOOPBACK_HOSTS.has(host)) return true;
    return allowed.has(host);
  };
}

export function createOriginPolicy(allowedOrigins = []) {
  const list = Array.isArray(allowedOrigins) ? allowedOrigins.map(String) : [];
  const allowAll = list.includes('*');
  const allowed = new Set(list);
  return function originAllowed(origin) {
    if (origin === undefined) return { ok: true };
    const value = String(origin);
    if (!value || value === 'null') return { ok: false };
    if (allowAll || allowed.has(value)) return { ok: true, echo: value };
    return { ok: false };
  };
}

export function createAuthorizer({ apiKey = '', noAuth = false } = {}) {
  const expected = Buffer.from(String(apiKey));
  return function authorized(req) {
    if (noAuth) return true;
    const header = req.headers.authorization ?? req.headers.Authorization ?? '';
    const match = BEARER.exec(String(header));
    if (!match) return false;
    const given = Buffer.from(match[1].trim());
    if (given.length !== expected.length) return false;
    return crypto.timingSafeEqual(given, expected);
  };
}

export function clientKeyFor(req, { apiKey = '', noAuth = false } = {}) {
  const ip = req.socket?.remoteAddress ?? 'local';
  if (noAuth) return `ip:${ip}`;
  const digest = crypto.createHash('sha256').update(String(apiKey)).digest('hex').slice(0, CLIENT_KEY_HASH_CHARS);
  return `key:${digest}:${ip}`;
}
