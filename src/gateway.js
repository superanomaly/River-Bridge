// Gateway OpenAI-compatible di atas Harness River Pilot.
//   POST /v1/chat/completions  ·  POST /v1/completions  ·  GET /v1/models  ·  GET /health
// Dipakai: `rp serve [--port 8787] [--host 127.0.0.1]`.

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

import { configPath } from './config.js';
import { EXIT } from './errors.js';

// Level effort River Pilot adalah kontrol reasoning/thinking-nya: low | high | max.
const EFFORT_MAP = Object.freeze({
  none: 'low',
  off: 'low',
  disabled: 'low',
  minimal: 'low',
  low: 'low',
  medium: 'high',
  high: 'high',
  on: 'high',
  enabled: 'high',
  xhigh: 'max',
  max: 'max',
});

export function mapEffort(value) {
  if (value === undefined || value === null || value === '') return undefined;
  const key = String(value).toLowerCase();
  return EFFORT_MAP[key] ?? key;
}

function budgetToEffort(tokens) {
  const n = Number(tokens);
  if (!Number.isFinite(n) || n <= 0) return undefined;
  if (n < 2048) return 'low';
  if (n < 8192) return 'high';
  return 'max';
}

/**
 * `thinking` / `reasoning` dari klien → effort River Pilot.
 *   false | {type:"disabled"} | {enabled:false} → low
 *   true  | {type:"enabled"}  | {enabled:true}  → high (atau dari budget_tokens/max_tokens)
 */
export function effortFromThinking(value) {
  if (value === undefined || value === null || value === '') return undefined;
  if (value === false) return 'low';
  if (value === true) return 'high';
  if (typeof value === 'number') return budgetToEffort(value);
  if (typeof value === 'string') return mapEffort(value);
  if (typeof value !== 'object') return undefined;
  const type = value.type ?? value.mode ?? value.state;
  if (typeof type === 'string' && /^(disabled|off|none|false|0)$/i.test(type)) return 'low';
  if (typeof type === 'string' && /^(enabled|on|true|1)$/i.test(type)) {
    return budgetToEffort(value.budget_tokens ?? value.budget ?? value.max_tokens) ?? 'high';
  }
  if (value.enabled === false) return 'low';
  if (value.enabled === true) {
    return budgetToEffort(value.budget_tokens ?? value.max_tokens) ?? 'high';
  }
  const budget = budgetToEffort(value.budget_tokens ?? value.max_tokens);
  if (budget) return budget;
  const effort = value.effort ?? value.level;
  if (effort !== undefined) return mapEffort(effort);
  return undefined;
}

/**
 * Effort final untuk satu permintaan:
 *   reasoning_effort / reasoning.effort / rp.effort (eksplisit) menang,
 *   lalu thinking / reasoning.enabled sebagai fallback.
 */
export function resolveEffort(body = {}, rp = {}) {
  const reasoning = body.reasoning;
  const explicit = body.reasoning_effort ?? (reasoning && typeof reasoning === 'object' ? reasoning.effort : reasoning) ?? rp.effort;
  const mapped = mapEffort(explicit);
  if (mapped) return mapped;
  return effortFromThinking(body.thinking) ?? effortFromThinking(reasoning);
}

export function contentText(content) {
  if (content === undefined || content === null) return '';
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === 'string') return part;
        if (!part || typeof part !== 'object') return '';
        if (typeof part.text === 'string') return part.text;
        if (typeof part.content === 'string') return part.content;
        return '';
      })
      .filter(Boolean)
      .join('\n');
  }
  if (typeof content === 'object' && typeof content.text === 'string') return content.text;
  return String(content);
}

export function buildPrompt(messages = [], { includeSystem = true } = {}) {
  const system = messages.filter((m) => m && m.role === 'system').map((m) => contentText(m.content)).filter(Boolean);
  const userMessages = messages.filter((m) => m && m.role === 'user');
  const last = userMessages[userMessages.length - 1];
  const user = last ? contentText(last.content) : '';
  const prefix = includeSystem && system.length ? `[Instruksi sistem dari klien]\n${system.join('\n\n')}\n\n[Pesan pengguna]\n` : '';
  return `${prefix}${user}`;
}

function estimateTokens(text) {
  const s = String(text ?? '');
  if (!s) return 0;
  return Math.max(1, Math.ceil(s.length / 4));
}

function sendJson(res, status, body, extraHeaders = {}) {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(text),
    ...extraHeaders,
  });
  res.end(text);
}

function openaiError(res, status, message, type = 'invalid_request_error', code = null) {
  sendJson(res, status, { error: { message, type, param: null, code } });
}

async function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > 10 * 1024 * 1024) {
        reject(Object.assign(new Error('body too large'), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function parseJsonSafe(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** Peta percakapan → thread, disimpan di ~/.config/rp/gateway-threads.json */
export class ThreadMap {
  constructor(file) {
    this.file = file;
  }

  load() {
    try {
      return JSON.parse(fs.readFileSync(this.file, 'utf8')) ?? {};
    } catch {
      return {};
    }
  }

  get(key) {
    return this.load()[key] ?? null;
  }

  set(key, threadId) {
    const data = this.load();
    data[key] = threadId;
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
    return threadId;
  }

  remove(key) {
    const data = this.load();
    if (key in data) {
      delete data[key];
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
    }
  }
}

/**
 * Buat server gateway. Semua ketergantungan dapat disuntik untuk pengujian.
 * @param {object} opts
 * @param {object} opts.harness   instans Harness (atau stub)
 * @param {object} [opts.config]  config rp
 * @param {string} [opts.apiKey]  kunci Bearer yang diwajibkan (kosong = tanpa auth)
 * @param {number} [opts.defaultTimeoutSecs]
 */
export function createGatewayServer({ harness, config = {}, apiKey = '', defaultTimeoutSecs = 300, threadMapFile = null } = {}) {
  const gateway = {
    thread: config.gatewayThread || 'OpenAI Gateway',
    cwd: config.gatewayCwd || '',
    worktree: Boolean(config.gatewayWorktree),
    flags: Array.isArray(config.gatewayFlags) ? config.gatewayFlags : [],
    defaultModel: config.gatewayModel || config.defaultModel || '',
    defaultEffort: config.defaultEffort || '',
  };
  const mapFile = threadMapFile || path.join(path.dirname(configPath()), 'gateway-threads.json');
  const threadMap = new ThreadMap(mapFile);
  const locks = new Map(); // threadId → promise chain

  function withLock(threadId, fn) {
    const prev = locks.get(threadId) ?? Promise.resolve();
    const next = prev.catch(() => {}).then(fn);
    locks.set(threadId, next.finally(() => {
      if (locks.get(threadId) === next) locks.delete(threadId);
    }));
    return next;
  }

  function authorized(req) {
    if (!apiKey) return true;
    const header = req.headers.authorization ?? req.headers.Authorization ?? '';
    const m = /^Bearer\s+(.+)$/i.exec(String(header));
    if (!m) return false;
    const given = Buffer.from(m[1].trim());
    const want = Buffer.from(String(apiKey));
    if (given.length !== want.length) return false;
    return crypto.timingSafeEqual(given, want);
  }

  async function resolveModelRoute(model, effort) {
    // Pastikan model ada di daftar; bila tidak, serahkan ke CLI (bisa jadi alias provider).
    return { model: model || gateway.defaultModel || '', effort: effort ?? gateway.defaultEffort };
  }

  async function findOrCreateThread({ title, model, effort, cwd, worktree, flags }) {
    const list = await harness.threadList({});
    const threads = Array.isArray(list.json) ? list.json : [];
    const existing = threads.find((t) => t.title === title);
    if (existing) return { threadId: existing.id, existed: true };
    return { threadId: null, existed: false };
  }

  async function createThread({ title, model, effort, cwd, worktree, branch, flags, prompt }) {
    const res = await harness.create(prompt, {
      title,
      model,
      effort,
      cwd: cwd || gateway.cwd || undefined,
      worktree: worktree ?? gateway.worktree,
      branch,
      flags: flags ?? gateway.flags,
      wait: false,
    });
    if (!res.ok || !res.json?.threadId) {
      throw Object.assign(new Error(res.stderr?.trim() || 'gagal membuat thread'), { statusCode: 502, kind: 'upstream' });
    }
    return res.json;
  }

  /** Jalankan satu percakapan → balasan teks. */
  async function converse({ prompt, model, effort, cwd, worktree, branch, flags, threadHint, user, timeoutSecs }) {
    const route = await resolveModelRoute(model, effort);
    let threadId = threadHint || null;
    let created = null;

    if (!threadId && user) {
      const mapped = threadMap.get(String(user));
      if (mapped) threadId = mapped;
    }

    if (!threadId) {
      // Thread bersama bawaan, atau thread per pengguna yang belum ada.
      const title = user ? `${gateway.thread} · ${user}` : gateway.thread;
      const found = await findOrCreateThread({ title });
      if (found.existed) {
        threadId = found.threadId;
        if (user) threadMap.set(String(user), threadId);
      }
    }

    const work = async () => {
      let requestId;
      if (!threadId) {
        const title = user ? `${gateway.thread} · ${user}` : gateway.thread;
        created = await createThread({ title, model: route.model, effort: route.effort, cwd, worktree, branch, flags, prompt });
        threadId = created.threadId;
        requestId = created.requestId;
        if (user) threadMap.set(String(user), threadId);
      } else {
        const sent = await harness.send(threadId, prompt, { key: undefined });
        if (!sent.ok || !sent.json?.requestId) {
          const message = sent.stderr?.trim() || `thread ${threadId} tidak bisa dikirimi pesan`;
          const err = Object.assign(new Error(message), { statusCode: 502, kind: 'upstream' });
          // thread mungkin sudah dihapus: buang dari peta pengguna
          if (user) threadMap.remove(String(user));
          throw err;
        }
        requestId = sent.json.requestId;
      }

      const limit = Number(timeoutSecs) > 0 ? Number(timeoutSecs) : defaultTimeoutSecs;
      const waited = await harness.wait(threadId, requestId, { timeoutSecs: limit });
      if (waited.code === EXIT.STILL_RUNNING) {
        return { outcome: 'timeout', threadId, requestId, reply: '', waited };
      }
      if (waited.code === EXIT.NEEDS_YOU) {
        // Thread berhenti untuk minta izin tool call / jawaban: teruskan sebagai data, bukan error 502.
        const data = waited.json ?? {};
        return {
          outcome: 'needs_you',
          threadId,
          requestId,
          reply: String(data.reply ?? ''),
          question: data.question ?? null,
          approval: data.approval ?? null,
          waited,
          data,
        };
      }
      if (!waited.ok) {
        throw Object.assign(new Error(waited.stderr?.trim() || 'thread gagal'), { statusCode: 502, kind: 'upstream' });
      }
      const data = waited.json ?? {};
      return { outcome: data.outcome ?? 'replied', threadId, requestId, reply: String(data.reply ?? ''), waited, data };
    };

    if (threadId) return withLock(threadId, work);
    return work();
  }

  function needsYouText(question, approval) {
    const parts = [];
    if (question) parts.push(`Thread River Pilot menunggu jawaban: ${question.question ?? question.title ?? JSON.stringify(question)}`);
    if (approval) parts.push(`Thread River Pilot meminta izin tool call: ${approval.title ?? approval.name ?? approval.tool ?? approval.request ?? JSON.stringify(approval)}`);
    if (!parts.length) parts.push('Thread River Pilot membutuhkan keputusan Anda (Needs you).');
    return parts.join('\n');
  }

  function buildCompletion({ model, reply, outcome, threadId, prompt, reasoningEffort, question = null, approval = null }) {
    const created = Math.floor(Date.now() / 1000);
    const content = reply || (outcome === 'needs_you' ? needsYouText(question, approval) : '');
    const promptTokens = estimateTokens(prompt);
    const completionTokens = estimateTokens(reply);
    return {
      id: `chatcmpl-rp-${crypto.randomUUID().replace(/-/g, '').slice(0, 24)}`,
      object: 'chat.completion',
      created,
      model: model || gateway.defaultModel || 'river-pilot',
      choices: [
        {
          index: 0,
          message: {
            role: 'assistant',
            content,
            ...(reasoningEffort ? { reasoning_effort: reasoningEffort } : {}),
          },
          finish_reason: outcome === 'timeout' ? 'length' : 'stop',
          logprobs: null,
        },
      ],
      usage: {
        prompt_tokens: promptTokens,
        completion_tokens: completionTokens,
        total_tokens: promptTokens + completionTokens,
        estimated: true,
      },
      'x_river_pilot': {
        thread_id: threadId,
        outcome,
        ...(question ? { question } : {}),
        ...(approval ? { approval } : {}),
      },
    };
  }

  function sse(res, chunks) {
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
    });
    for (const chunk of chunks) res.write(`data: ${JSON.stringify(chunk)}\n\n`);
    res.write('data: [DONE]\n\n');
    res.end();
  }

  async function handleChatCompletions(req, res) {
    const raw = await readBody(req);
    const body = parseJsonSafe(raw);
    if (!body || typeof body !== 'object') return openaiError(res, 400, 'body harus JSON yang valid');
    const messages = Array.isArray(body.messages) ? body.messages : null;
    if (!messages) return openaiError(res, 400, 'field "messages" wajib berupa array');

    const rp = body.rp && typeof body.rp === 'object' ? body.rp : {};
    const modelInput = typeof body.model === 'string' ? body.model.trim() : '';
    const model = modelInput && !/^(rp|river-pilot|openai-gateway)$/i.test(modelInput) ? modelInput : (rp.model || gateway.defaultModel || '');
    const effort = resolveEffort(body, rp);
    const prompt = buildPrompt(messages, { includeSystem: true });
    if (!prompt.trim()) return openaiError(res, 400, 'tidak ada pesan pengguna');

    const threadHint = req.headers['x-rp-thread'] || body.thread_id || body.thread || rp.thread || '';
    const user = body.user && String(body.user) !== 'anonymous' ? String(body.user) : '';
    const timeoutSecs = body.timeout ?? rp.timeout ?? undefined;

    const result = await converse({
      prompt,
      model,
      effort,
      cwd: rp.cwd,
      worktree: rp.worktree,
      branch: rp.branch,
      flags: rp.flags,
      threadHint: threadHint ? String(threadHint) : '',
      user,
      timeoutSecs,
    });

    const completion = buildCompletion({
      model: modelInput || model,
      reply: result.reply,
      outcome: result.outcome,
      threadId: result.threadId,
      prompt,
      reasoningEffort: effort,
      question: result.question ?? null,
      approval: result.approval ?? null,
    });

    if (body.stream) {
      const id = completion.id;
      const created = completion.created;
      const chunks = [
        { id, object: 'chat.completion.chunk', created, model: completion.model, choices: [{ index: 0, delta: { role: 'assistant' }, finish_reason: null }] },
        ...(result.reply ? [{ id, object: 'chat.completion.chunk', created, model: completion.model, choices: [{ index: 0, delta: { content: result.reply }, finish_reason: null }] }] : []),
        { id, object: 'chat.completion.chunk', created, model: completion.model, choices: [{ index: 0, delta: {}, finish_reason: completion.choices[0].finish_reason }] },
      ];
      return sse(res, chunks);
    }
    return sendJson(res, 200, completion);
  }

  async function handleCompletions(req, res) {
    const raw = await readBody(req);
    const body = parseJsonSafe(raw);
    if (!body || typeof body !== 'object') return openaiError(res, 400, 'body harus JSON yang valid');
    const prompt = typeof body.prompt === 'string' ? body.prompt : Array.isArray(body.prompt) ? body.prompt.join('\n') : '';
    if (!prompt.trim()) return openaiError(res, 400, 'field "prompt" wajib diisi');
    const rp = body.rp && typeof body.rp === 'object' ? body.rp : {};
    const modelInput = typeof body.model === 'string' ? body.model.trim() : '';
    const model = modelInput && !/^(rp|river-pilot|openai-gateway)$/i.test(modelInput) ? modelInput : (rp.model || gateway.defaultModel || '');
    const effort = resolveEffort(body, rp);
    const result = await converse({
      prompt,
      model,
      effort,
      cwd: rp.cwd,
      worktree: rp.worktree,
      branch: rp.branch,
      flags: rp.flags,
      threadHint: body.thread_id || req.headers['x-rp-thread'] || '',
      user: body.user && String(body.user) !== 'anonymous' ? String(body.user) : '',
      timeoutSecs: body.timeout ?? rp.timeout,
    });
    const created = Math.floor(Date.now() / 1000);
    const promptTokens = estimateTokens(prompt);
    const completionTokens = estimateTokens(result.reply);
    return sendJson(res, 200, {
      id: `cmpl-rp-${crypto.randomUUID().replace(/-/g, '').slice(0, 24)}`,
      object: 'text_completion',
      created,
      model: modelInput || model || 'river-pilot',
      choices: [{ text: result.reply, index: 0, logprobs: null, finish_reason: result.outcome === 'timeout' ? 'length' : 'stop' }],
      usage: { prompt_tokens: promptTokens, completion_tokens: completionTokens, total_tokens: promptTokens + completionTokens, estimated: true },
      'x_river_pilot': { thread_id: result.threadId, outcome: result.outcome },
    });
  }

  async function handleModels(res) {
    const res2 = await harness.models();
    const list = Array.isArray(res2.json?.models) ? res2.json.models : [];
    const created = Math.floor(Date.now() / 1000);
    const data = list.map((m) => ({
      id: m.id,
      object: 'model',
      created,
      owned_by: m.owner ?? m.provider ?? 'river-pilot',
      provider: m.provider,
      api: m.api,
      efforts: m.efforts,
      badge: m.offer?.badge ?? null,
    }));
    if (gateway.defaultModel && !data.some((d) => d.id === gateway.defaultModel)) {
      data.unshift({ id: gateway.defaultModel, object: 'model', created, owned_by: 'river-pilot' });
    }
    return sendJson(res, 200, { object: 'list', data });
  }

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      if (req.method === 'GET' && (url.pathname === '/health' || url.pathname === '/v1/health')) {
        return sendJson(res, 200, { status: 'ok', service: 'river-cli-api gateway', thread: gateway.thread });
      }
      if (req.method === 'GET' && url.pathname === '/v1/models') {
        if (!authorized(req)) return openaiError(res, 401, 'kunci API salah atau tidak ada', 'authentication_error', 'invalid_api_key');
        return await handleModels(res);
      }
      if (req.method === 'POST' && url.pathname === '/v1/chat/completions') {
        if (!authorized(req)) return openaiError(res, 401, 'kunci API salah atau tidak ada', 'authentication_error', 'invalid_api_key');
        return await handleChatCompletions(req, res);
      }
      if (req.method === 'POST' && url.pathname === '/v1/completions') {
        if (!authorized(req)) return openaiError(res, 401, 'kunci API salah atau tidak ada', 'authentication_error', 'invalid_api_key');
        return await handleCompletions(req, res);
      }
      if (req.method === 'GET' && url.pathname === '/v1/threads') {
        if (!authorized(req)) return openaiError(res, 401, 'kunci API salah atau tidak ada', 'authentication_error', 'invalid_api_key');
        const list = await harness.threadList({});
        return sendJson(res, 200, { object: 'list', data: Array.isArray(list.json) ? list.json : [] });
      }
      return openaiError(res, 404, `rute tidak dikenal: ${req.method} ${url.pathname}`);
    } catch (e) {
      if (!res.headersSent) {
        return openaiError(res, e.statusCode ?? 500, e.message ?? 'kesalahan internal', e.kind === 'upstream' ? 'upstream_error' : 'server_error');
      }
      try {
        res.end();
      } catch {
        /* sudah ditutup */
      }
    }
  });

  return server;
}
