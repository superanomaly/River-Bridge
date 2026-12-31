// Gateway OpenAI-compatible di atas Harness River Pilot.
//   POST /v1/chat/completions   POST /v1/responses   POST /v1/completions
//   GET  /v1/models             GET  /v1/models/:id  GET  /v1/usage
//   GET  /v1/threads            GET  /health
// Dipakai: `rp serve [--port 8787] [--host 127.0.0.1]`.
//
// Semua state (config, peta percakapan, catatan token) berada di folder kerja: `.rp/`.

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

import { configPath, statePath } from './config.js';
import { EXIT } from './errors.js';

// Level effort River Pilot adalah kontrol reasoning/thinking-nya: low | medium | high | max.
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

export function mapEffort(value) {
  if (value === undefined || value === null || value === '') return undefined;
  const key = String(value).toLowerCase();
  return EFFORT_MAP[key] ?? key;
}

/** Anggaran token thinking → level effort River Pilot. */
function budgetToEffort(tokens) {
  const n = Number(tokens);
  if (!Number.isFinite(n) || n <= 0) return undefined;
  if (n < 2048) return 'low';
  if (n < 8192) return 'medium';
  if (n < 32768) return 'high';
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

// ------------------------------------------------------------------ tools -- //

/**
 * Normalisasi `tools` / `functions` dari klien (Chat Completions, Responses, legacy)
 * menjadi [{ name, description, parameters }].
 */
export function normalizeTools(body = {}) {
  const out = [];
  const add = (fn) => {
    if (!fn || typeof fn !== 'object' || !fn.name) return;
    out.push({
      name: String(fn.name),
      description: String(fn.description ?? ''),
      parameters: fn.parameters ?? { type: 'object', properties: {} },
    });
  };
  for (const t of Array.isArray(body.tools) ? body.tools : []) {
    if (!t || typeof t !== 'object') continue;
    // Chat Completions: { type:"function", function:{ name, ... } }
    if (t.function && typeof t.function === 'object') add(t.function);
    // Responses API: { type:"function", name, description, parameters }
    else if (t.type === 'function' || t.name) add(t);
  }
  for (const fn of Array.isArray(body.functions) ? body.functions : []) add(fn);
  return out;
}

/** `tool_choice` / `function_call` → null | 'auto' | 'required' | 'none' | { name }. */
export function normalizeToolChoice(body = {}) {
  const raw = body.tool_choice ?? body.function_call;
  if (raw === undefined || raw === null) return null;
  if (typeof raw === 'string') {
    const v = raw.toLowerCase();
    if (v === 'none' || v === 'auto' || v === 'required' || v === 'any') return v === 'any' ? 'required' : v;
    return null;
  }
  if (typeof raw === 'object') {
    const name = raw?.function?.name ?? raw?.name;
    if (name) return { name: String(name) };
  }
  return null;
}

function toolSection(tools, toolChoice) {
  const lines = ['[Alat (tools) yang tersedia milik klien]', 'Klien menyediakan fungsi berikut, dengan parameter JSON Schema:'];
  for (const t of tools) {
    lines.push(`- ${t.name}${t.description ? `: ${t.description}` : ''}`);
    lines.push(`  parameters: ${JSON.stringify(t.parameters)}`);
  }
  lines.push('Aturan: bila perlu memanggil alat, balas HANYA dengan JSON satu baris tanpa teks lain:');
  lines.push('{"tool_calls":[{"name":"<nama>","arguments":{...}}]}');
  lines.push('Bila tidak perlu memanggil alat, balas dengan teks biasa.');
  if (toolChoice === 'required') lines.push('Anda WAJIB memanggil minimal satu alat pada balasan ini.');
  if (toolChoice && typeof toolChoice === 'object' && toolChoice.name) lines.push(`Panggil alat "${toolChoice.name}" pada balasan ini.`);
  return lines.join('\n');
}

function renderMessage(m) {
  const text = contentText(m.content);
  if (m.role === 'assistant') {
    const calls = Array.isArray(m.tool_calls) ? m.tool_calls : m.function_call ? [{ function: m.function_call }] : [];
    if (calls.length) {
      const described = calls.map((c) => `${c.function?.name ?? c.name ?? '?'}(${typeof c.function?.arguments === 'string' ? c.function.arguments : JSON.stringify(c.function?.arguments ?? c.arguments ?? {})})`).join(', ');
      return `Asisten (memanggil alat): ${described}${text ? `\n${text}` : ''}`;
    }
    return `Asisten: ${text}`;
  }
  if (m.role === 'tool' || m.role === 'function') {
    return `[Hasil alat ${m.name ?? m.tool_call_id ?? ''}]\n${text}`;
  }
  return `Pengguna: ${text}`;
}

/**
 * Susun prompt dari array `messages` (Chat Completions) + daftar tools opsional.
 * Pesan pengguna terakhir selalu berada di akhir prompt.
 */
export function buildPrompt(messages = [], { includeSystem = true, tools = [], toolChoice = null, maxOutputTokens = 0 } = {}) {
  const system = messages.filter((m) => m && m.role === 'system').map((m) => contentText(m.content)).filter(Boolean);
  const convo = messages.filter((m) => m && ['user', 'assistant', 'tool', 'function'].includes(m.role));
  let lastIdx = -1;
  for (let i = convo.length - 1; i >= 0; i--) {
    if (convo[i].role === 'user') {
      lastIdx = i;
      break;
    }
  }
  const history = lastIdx > 0 ? convo.slice(0, lastIdx) : [];
  // Segmen terakhir: pesan pengguna terakhir + apa pun sesudahnya (mis. tool call & hasilnya).
  const tail = lastIdx >= 0 ? convo.slice(lastIdx) : convo.slice(-1);
  let current = '';
  if (tail.length && tail[0].role === 'user') {
    const following = tail.slice(1);
    current = `[Pesan pengguna]\n${contentText(tail[0].content)}${following.length ? `\n\n${following.map(renderMessage).join('\n\n')}` : ''}`;
  } else {
    current = tail.map(renderMessage).join('\n\n');
  }

  const parts = [];
  if (includeSystem && system.length) parts.push(`[Instruksi sistem dari klien]\n${system.join('\n\n')}`);
  if (tools.length) parts.push(toolSection(tools, toolChoice));
  if (Number(maxOutputTokens) > 0) parts.push(`[Batas keluaran]\nJawab maksimal ${Number(maxOutputTokens)} token.`);
  if (history.length) parts.push(`[Riwayat percakapan]\n${history.map(renderMessage).join('\n\n')}`);
  if (!parts.length) return current.replace(/^\[Pesan pengguna\]\n/, '');
  return `${parts.join('\n\n')}\n\n${current}`;
}

/** Cari JSON tool call di balasan model. */
export function parseToolCalls(text, toolNames = []) {
  const raw = String(text ?? '').trim();
  if (!raw || !raw.includes('{')) return null;
  const candidates = [];
  const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(raw);
  if (fence) candidates.push(fence[1].trim());
  candidates.push(raw);
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start >= 0 && end > start) candidates.push(raw.slice(start, end + 1));

  for (const candidate of candidates) {
    let parsed;
    try {
      parsed = JSON.parse(candidate);
    } catch {
      continue;
    }
    if (!parsed || typeof parsed !== 'object') continue;
    let list = null;
    if (Array.isArray(parsed.tool_calls)) list = parsed.tool_calls;
    else if (parsed.function_call) list = [parsed.function_call];
    else if (parsed.tool_call) list = Array.isArray(parsed.tool_call) ? parsed.tool_call : [parsed.tool_call];
    else if (typeof parsed.name === 'string' && ('arguments' in parsed || 'parameters' in parsed)) list = [parsed];
    if (!list || !list.length) continue;

    const calls = [];
    for (const item of list) {
      const fn = item?.function ?? item ?? {};
      const name = String(fn.name ?? item?.name ?? '').trim();
      if (!name) continue;
      if (toolNames.length && !toolNames.includes(name)) continue;
      let args = fn.arguments ?? item?.arguments ?? item?.parameters ?? {};
      if (typeof args !== 'string') args = JSON.stringify(args ?? {});
      calls.push({
        id: `call_${crypto.randomBytes(9).toString('hex')}`,
        type: 'function',
        function: { name, arguments: args },
      });
    }
    if (calls.length) return calls;
  }
  return null;
}

// ----------------------------------------------------- token & pemakaian -- //

export function estimateTokens(text) {
  const s = String(text ?? '');
  if (!s) return 0;
  return Math.max(1, Math.ceil(s.length / 4));
}

/** Potong teks agar muat dalam anggaran token (±4 karakter/token). */
export function truncateToTokens(text, maxTokens) {
  const s = String(text ?? '');
  const limit = Math.max(1, Number(maxTokens) || 0) * 4;
  if (!s) return { text: '', truncated: false };
  if (s.length <= limit) return { text: s, truncated: false };
  let cut = s.slice(0, limit);
  const nl = cut.lastIndexOf('\n');
  const sp = cut.lastIndexOf(' ');
  if (nl > limit * 0.6) cut = cut.slice(0, nl);
  else if (sp > limit * 0.6) cut = cut.slice(0, sp);
  return { text: cut, truncated: true };
}

/** Buang pesan lama (kecuali system) agar prompt muat dalam context_window. */
export function trimMessages(messages = [], maxPromptTokens = 0) {
  const budget = Number(maxPromptTokens) || 0;
  if (budget <= 0 || !Array.isArray(messages)) return messages;
  const system = messages.filter((m) => m && m.role === 'system');
  const rest = messages.filter((m) => m && m.role !== 'system');
  const cost = (m) => estimateTokens(contentText(m.content)) + (m.tool_calls ? estimateTokens(JSON.stringify(m.tool_calls)) : 0) + 4;
  let used = system.reduce((n, m) => n + cost(m), 0);
  const kept = [];
  for (let i = rest.length - 1; i >= 0; i--) {
    const c = cost(rest[i]);
    if (kept.length && used + c > budget) break;
    used += c;
    kept.unshift(rest[i]);
  }
  return [...system, ...kept];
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

/** Catatan pemakaian token (.rp/usage.jsonl) — satu baris JSON per permintaan. */
export class UsageLog {
  constructor(file) {
    this.file = file;
  }

  append(entry) {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.appendFileSync(this.file, `${JSON.stringify(entry)}\n`, 'utf8');
    return entry;
  }

  entries() {
    let raw = '';
    try {
      raw = fs.readFileSync(this.file, 'utf8');
    } catch {
      return [];
    }
    const out = [];
    for (const line of raw.split('\n')) {
      if (!line.trim()) continue;
      try {
        out.push(JSON.parse(line));
      } catch {
        /* baris rusak diabaikan */
      }
    }
    return out;
  }

  summary() {
    const rows = this.entries();
    const sum = {
      requests: rows.length,
      prompt_tokens: 0,
      completion_tokens: 0,
      total_tokens: 0,
      cached_tokens: 0,
      reasoning_tokens: 0,
      estimated: true,
      since: rows.length ? rows[0].at ?? null : null,
      until: rows.length ? rows[rows.length - 1].at ?? null : null,
      by_model: {},
      by_user: {},
      by_outcome: {},
    };
    const bump = (bucket, key, row) => {
      const k = key || '(tanpa)';
      bucket[k] ??= { requests: 0, prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };
      bucket[k].requests += 1;
      bucket[k].prompt_tokens += row.prompt_tokens ?? 0;
      bucket[k].completion_tokens += row.completion_tokens ?? 0;
      bucket[k].total_tokens += row.total_tokens ?? 0;
    };
    for (const row of rows) {
      sum.prompt_tokens += row.prompt_tokens ?? 0;
      sum.completion_tokens += row.completion_tokens ?? 0;
      sum.total_tokens += row.total_tokens ?? 0;
      sum.cached_tokens += row.cached_tokens ?? 0;
      sum.reasoning_tokens += row.reasoning_tokens ?? 0;
      bump(sum.by_model, row.model, row);
      bump(sum.by_user, row.user, row);
      sum.by_outcome[row.outcome ?? 'replied'] = (sum.by_outcome[row.outcome ?? 'replied'] ?? 0) + 1;
    }
    return sum;
  }
}

// -------------------------------------------------------------- utilitas -- //

function sendJson(res, status, body, extraHeaders = {}) {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(text),
    ...extraHeaders,
  });
  res.end(text);
}

function openaiError(res, status, message, type = 'invalid_request_error', code = null, param = null) {
  sendJson(res, status, { error: { message, type, param, code } });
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

/** Header `x-rp-thread` / `x-conversation-id` dijadikan petunjuk di body. */
function withHeaderHints(req, body) {
  const thread = req.headers['x-rp-thread'];
  const conv = req.headers['x-conversation-id'];
  if (thread && !body.thread_id && !body.thread) body.thread_id = String(Array.isArray(thread) ? thread[0] : thread);
  if (conv && !body.conversation_id && !body.conversationId) body.conversation_id = String(Array.isArray(conv) ? conv[0] : conv);
  return body;
}

function randomId(bytes = 12) {
  return crypto.randomBytes(bytes).toString('hex');
}

/** Peta percakapan → thread, disimpan di `.rp/gateway-threads.json`. */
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

const CORE_MODEL = /^(rp|river-pilot|openai-gateway)$/i;

// ------------------------------------------------------------- gateway -- //

/**
 * Buat server gateway. Semua ketergantungan dapat disuntik untuk pengujian.
 * @param {object} opts
 * @param {object} opts.harness   instans Harness (atau stub)
 * @param {object} [opts.config]  config rp
 * @param {string} [opts.apiKey]  kunci Bearer yang diwajibkan (kosong = tanpa auth)
 * @param {number} [opts.defaultTimeoutSecs]
 */
export function createGatewayServer({ harness, config = {}, apiKey = '', defaultTimeoutSecs = null, threadMapFile = null, usageLogFile = null, clock = () => Date.now() } = {}) {
  const gateway = {
    thread: config.gatewayThread || 'OpenAI Gateway',
    // per-request: tiap permintaan tanpa `user`/conversation_id dapat thread sendiri (paralel).
    // per-user: satu thread per `user` (atau per permintaan bila tanpa user). shared: satu thread bersama.
    threadMode: ['per-request', 'per-user', 'shared'].includes(config.gatewayThreadMode) ? config.gatewayThreadMode : 'per-request',
    placementAfter: config.gatewayThreadPlacement === undefined ? 'backlog' : config.gatewayThreadPlacement,
    cwd: config.gatewayCwd || '',
    worktree: Boolean(config.gatewayWorktree),
    flags: Array.isArray(config.gatewayFlags) ? config.gatewayFlags : [],
    defaultModel: config.gatewayModel || config.defaultModel || '',
    defaultEffort: config.gatewayEffort || config.defaultEffort || '',
    defaultContextWindow: Number(config.gatewayContextWindow) > 0 ? Number(config.gatewayContextWindow) : 0,
    defaultMaxTokens: Number(config.gatewayMaxTokens) > 0 ? Number(config.gatewayMaxTokens) : 0,
    timeoutSecs: Number(defaultTimeoutSecs ?? config.gatewayTimeoutSecs ?? 300) || 300,
    usageLog: config.usageLog !== false,
  };
  const mapFile = threadMapFile || statePath('gateway-threads.json');
  const threadMap = new ThreadMap(mapFile);
  const usageLog = new UsageLog(usageLogFile || statePath('usage.jsonl'));
  const locks = new Map(); // threadId → promise chain

  function withLock(lockId, fn) {
    const prev = locks.get(lockId) ?? Promise.resolve();
    const next = prev.then(fn, fn);
    // Rantai kunci tidak boleh menyimpan rejection (bisa jadi unhandled); pemanggil tetap menerima `next`.
    const quiet = next.catch(() => {});
    const tail = quiet.then(() => {
      if (locks.get(lockId) === tail) locks.delete(lockId);
    });
    locks.set(lockId, tail);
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

  function resolveModelRoute(model, effort) {
    return {
      model: model || gateway.defaultModel || '',
      effort: effort ?? (gateway.defaultEffort || undefined),
    };
  }

  async function findThreadByTitle(title) {
    const list = await harness.threadList({});
    const threads = Array.isArray(list.json) ? list.json : [];
    const existing = threads.find((t) => t.title === title);
    return existing ? existing.id : null;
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

  /** Terapkan context window ke thread; error upstream → 400 dengan pesan aslinya. */
  async function applyContextWindow(threadId, contextWindow) {
    const r = await harness.setModel(threadId, { contextWindow });
    if (!r.ok) {
      const msg = r.stderr?.trim() || r.json?.error || 'context window tidak didukung model ini';
      throw Object.assign(new Error(msg), { statusCode: 400, kind: 'invalid_request', param: 'context_window' });
    }
  }

  async function afterReply(threadId, { fresh, contextWindow }) {
    if (!fresh) return;
    try {
      if (contextWindow > 0) await applyContextWindow(threadId, contextWindow);
    } catch {
      /* thread tetap jalan; window bisa diatur ulang pada permintaan berikutnya */
    }
    if (gateway.placementAfter) {
      try {
        await harness.act('set_placement', { id: threadId, placement: gateway.placementAfter });
      } catch {
        /* bukan hal fatal */
      }
    }
  }

  /** Kunci percakapan: explicit thread > conversation_id > user > mode shared. */
  function conversationKey({ threadHint, user, conversationId }) {
    if (threadHint) return null;
    if (conversationId) return `conv:${conversationId}`;
    if (user) return `user:${user}`;
    if (gateway.threadMode === 'shared') return 'shared';
    return null;
  }

  /** Jalankan satu percakapan → balasan teks. */
  async function converse({ prompt, model, effort, cwd, worktree, branch, flags, threadHint, user, conversationId, timeoutSecs, contextWindow }) {
    const route = resolveModelRoute(model, effort);
    const key = conversationKey({ threadHint, user, conversationId });
    const windowTokens = Number(contextWindow) > 0 ? Number(contextWindow) : 0;

    const work = async () => {
      let requestId;
      let fresh = false;
      let threadId = threadHint ? String(threadHint) : null;
      if (!threadId && key) threadId = threadMap.get(key);
      const makeTitle = () => {
        if (key === 'shared') return gateway.thread;
        if (user) return `${gateway.thread} · ${user}`;
        if (conversationId) return `${gateway.thread} · ${conversationId}`;
        return `${gateway.thread} · ${randomId(3)}`;
      };

      const spawn = async () => {
        const created = await createThread({ title: makeTitle(), model: route.model, effort: route.effort, cwd, worktree, branch, flags, prompt });
        threadId = created.threadId;
        requestId = created.requestId;
        fresh = true;
        if (key) threadMap.set(key, threadId);
      };

      if (!threadId) {
        if (key === 'shared') {
          const existing = await findThreadByTitle(gateway.thread);
          if (existing) {
            threadId = existing;
            threadMap.set(key, threadId);
          }
        }
      }

      if (!threadId) {
        await spawn();
      } else {
        if (windowTokens > 0) await applyContextWindow(threadId, windowTokens);
        const sent = await harness.send(threadId, prompt, { key: undefined });
        if (!sent.ok || !sent.json?.requestId) {
          if (threadHint) {
            const message = sent.stderr?.trim() || `thread ${threadId} tidak bisa dikirimi pesan`;
            throw Object.assign(new Error(message), { statusCode: 502, kind: 'upstream' });
          }
          // thread hasil peta mungkin sudah dihapus: buat pengganti sekali
          if (key) threadMap.remove(key);
          threadId = null;
          await spawn();
        } else {
          requestId = sent.json.requestId;
        }
      }

      const limit = Number(timeoutSecs) > 0 ? Number(timeoutSecs) : gateway.timeoutSecs;
      const waited = await harness.wait(threadId, requestId, { timeoutSecs: limit });
      await afterReply(threadId, { fresh, contextWindow: windowTokens });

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

    // Satu kunci per percakapan (diserialkan), percakapan berbeda berjalan paralel.
    if (key) return withLock(`key:${key}`, work);
    if (threadHint) return withLock(`thread:${String(threadHint)}`, work);
    return work();
  }

  /** Teks reasoning yang ditulis River Pilot sejak request dimulai (untuk hitung token reasoning). */
  async function measureReasoning(threadId, sinceIso) {
    if (typeof harness.transcript !== 'function' || !threadId) return '';
    try {
      const r = await harness.transcript(threadId);
      const items = Array.isArray(r?.json?.items) ? r.json.items : [];
      return items
        .filter((it) => it && it.kind === 'reasoning' && (!sinceIso || String(it.at ?? '') >= sinceIso))
        .map((it) => String(it.text ?? ''))
        .join('\n');
    } catch {
      return '';
    }
  }

  function needsYouText(question, approval) {
    const parts = [];
    if (question) parts.push(`Thread River Pilot menunggu jawaban: ${question.question ?? question.title ?? JSON.stringify(question)}`);
    if (approval) parts.push(`Thread River Pilot meminta izin tool call: ${approval.title ?? approval.name ?? approval.tool ?? approval.request ?? JSON.stringify(approval)}`);
    if (!parts.length) parts.push('Thread River Pilot membutuhkan keputusan Anda (Needs you).');
    return parts.join('\n');
  }

  /**
   * Jalur bersama semua endpoint: prompt → thread → balasan → tool call / potong → usage.
   */
  async function run({ body = {}, rp = {}, messages, modelInput, isResponses = false }) {
    const model = modelInput && !CORE_MODEL.test(modelInput) ? modelInput : (rp.model || gateway.defaultModel || '');
    const effort = resolveEffort(body, rp);
    const maxTokens = Number(body.max_completion_tokens ?? body.max_tokens ?? body.max_output_tokens ?? rp.max_tokens ?? rp.maxOutputTokens ?? gateway.defaultMaxTokens) || 0;
    const contextWindow = Number(body.context_window ?? body.contextWindow ?? body.max_context_tokens ?? rp.contextWindow ?? rp.context_window ?? gateway.defaultContextWindow) || 0;
    let tools = normalizeTools(body);
    const toolChoice = normalizeToolChoice(body);
    if (Array.isArray(body.tools) && body.tools.length && !tools.length && !isResponses) {
      // tools dikirim tapi tidak satu pun berbentuk fungsi yang dikenali
      throw Object.assign(new Error('field "tools" tidak memuat definisi fungsi yang valid (butuh type:"function" + name/parameters)'), { statusCode: 400, param: 'tools' });
    }
    if (toolChoice === 'none') tools = [];
    const budgetMessages = contextWindow > 0 ? trimMessages(messages, contextWindow) : messages;
    const prompt = buildPrompt(budgetMessages, { includeSystem: true, tools, toolChoice, maxOutputTokens: maxTokens });
    if (!prompt.trim()) {
      throw Object.assign(new Error('tidak ada pesan pengguna'), { statusCode: 400, param: 'messages' });
    }

    const threadHint = body.thread_id || body.thread || rp.thread || '';
    const user = body.user && String(body.user) !== 'anonymous' ? String(body.user) : '';
    const conversationId = body.conversation_id || body.conversationId || rp.conversation || '';
    const timeoutSecs = body.timeout ?? rp.timeout ?? undefined;
    const startedAt = new Date(clock()).toISOString();
    const t0 = clock();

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
      conversationId: conversationId ? String(conversationId) : '',
      timeoutSecs,
      contextWindow,
    });
    const durationMs = clock() - t0;

    const toolCalls = tools.length && result.outcome !== 'timeout' ? parseToolCalls(result.reply, tools.map((t) => t.name)) : null;
    let text = result.reply || (result.outcome === 'needs_you' ? needsYouText(result.question, result.approval) : '');
    let truncated = false;
    if (toolCalls) {
      text = '';
    } else if (maxTokens > 0 && text) {
      const cut = truncateToTokens(text, maxTokens);
      text = cut.text;
      truncated = cut.truncated;
    }
    const reasoningText = await measureReasoning(result.threadId, startedAt);
    const usage = usageFrom({ prompt, reply: toolCalls ? result.reply || '' : text, reasoning: reasoningText });
    const finishReason = result.outcome === 'timeout' ? 'length' : toolCalls ? 'tool_calls' : truncated ? 'length' : 'stop';
    const effectiveEffort = effort ?? gateway.defaultEffort ?? null;
    return {
      prompt,
      result,
      toolCalls,
      text,
      truncated,
      usage,
      finishReason,
      durationMs,
      effort: effectiveEffort,
      model: modelInput || model || 'river-pilot',
      requestModel: model,
      body,
      user,
      conversationId,
      startIso: startedAt,
      contextWindowTokens: contextWindow,
      maxTokens,
      tools,
    };
  }

  function logUsage(out, { id, stream, kind }) {
    if (!gateway.usageLog) return;
    try {
      usageLog.append({
        at: new Date(clock()).toISOString(),
        request_id: id,
        kind,
        model: out.model,
        effort: out.effort,
        thread_id: out.result.threadId,
        user: out.user || null,
        conversation_id: out.conversationId || null,
        outcome: out.result.outcome,
        stream: Boolean(stream),
        finish_reason: out.finishReason,
        prompt_tokens: out.usage.prompt_tokens,
        completion_tokens: out.usage.completion_tokens,
        total_tokens: out.usage.total_tokens,
        cached_tokens: out.usage.prompt_tokens_details.cached_tokens,
        reasoning_tokens: out.usage.completion_tokens_details.reasoning_tokens,
        estimated: true,
        duration_ms: out.durationMs,
        tools: out.tools?.length ?? 0,
        max_tokens: out.maxTokens || null,
        context_window: out.contextWindowTokens || null,
      });
    } catch {
      /* catatan gagal tidak boleh menggagalkan permintaan */
    }
  }

  function buildCompletion(out) {
    const created = Math.floor(clock() / 1000);
    return {
      id: `chatcmpl-rp-${randomId(12)}`,
      object: 'chat.completion',
      created,
      model: out.model,
      choices: [
        {
          index: 0,
          message: {
            role: 'assistant',
            content: out.toolCalls ? null : out.text,
            ...(out.toolCalls ? { tool_calls: out.toolCalls } : {}),
            ...(out.effort ? { reasoning_effort: out.effort } : {}),
          },
          finish_reason: out.finishReason,
          logprobs: null,
        },
      ],
      usage: out.usage,
      system_fingerprint: 'fp_rp_gateway',
      'x_river_pilot': {
        thread_id: out.result.threadId,
        outcome: out.result.outcome,
        effort: out.effort,
        ...(out.result.question ? { question: out.result.question } : {}),
        ...(out.result.approval ? { approval: out.result.approval } : {}),
        ...(out.truncated ? { truncated: true } : {}),
        ...(out.tools.length ? { tools: out.tools.map((t) => t.name) } : {}),
        usage_estimated: true,
      },
    };
  }

  function sseChat(res, out, completion, { includeUsage = false } = {}) {
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
    });
    const send = (chunk) => res.write(`data: ${JSON.stringify(chunk)}\n\n`);
    const { id, created, model } = completion;
    const base = { id, object: 'chat.completion.chunk', created, model, system_fingerprint: 'fp_rp_gateway' };
    send({ ...base, choices: [{ index: 0, delta: { role: 'assistant' }, finish_reason: null, logprobs: null }] });
    if (out.toolCalls) {
      out.toolCalls.forEach((call, index) => {
        send({
          ...base,
          choices: [{ index: 0, delta: { tool_calls: [{ index, id: call.id, type: 'function', function: call.function }] }, finish_reason: null, logprobs: null }],
        });
      });
    } else if (out.text) {
      send({ ...base, choices: [{ index: 0, delta: { content: out.text }, finish_reason: null, logprobs: null }] });
    }
    send({ ...base, choices: [{ index: 0, delta: {}, finish_reason: out.finishReason, logprobs: null }] });
    if (includeUsage) send({ ...base, choices: [], usage: out.usage });
    res.write('data: [DONE]\n\n');
    res.end();
  }

  async function handleChatCompletions(req, res) {
    const raw = await readBody(req);
    const parsed = parseJsonSafe(raw);
    if (!parsed || typeof parsed !== 'object') return openaiError(res, 400, 'body harus JSON yang valid');
    const body = withHeaderHints(req, parsed);
    const messages = Array.isArray(body.messages) ? body.messages : null;
    if (!messages) return openaiError(res, 400, 'field "messages" wajib berupa array');
    const rp = body.rp && typeof body.rp === 'object' ? body.rp : {};
    const modelInput = typeof body.model === 'string' ? body.model.trim() : '';
    const out = await run({ body, rp, messages, modelInput });
    const completion = buildCompletion(out);
    logUsage(out, { id: completion.id, stream: body.stream, kind: 'chat.completions' });

    if (body.stream) {
      const includeUsage = Boolean(body.stream_options?.include_usage);
      return sseChat(res, out, completion, { includeUsage });
    }
    return sendJson(res, 200, completion);
  }

  async function handleCompletions(req, res) {
    const raw = await readBody(req);
    const parsed = parseJsonSafe(raw);
    if (!parsed || typeof parsed !== 'object') return openaiError(res, 400, 'body harus JSON yang valid');
    const body = withHeaderHints(req, parsed);
    const prompt = typeof body.prompt === 'string' ? body.prompt : Array.isArray(body.prompt) ? body.prompt.join('\n') : '';
    if (!prompt.trim()) return openaiError(res, 400, 'field "prompt" wajib diisi');
    const rp = body.rp && typeof body.rp === 'object' ? body.rp : {};
    const modelInput = typeof body.model === 'string' ? body.model.trim() : '';
    const out = await run({ body, rp, messages: [{ role: 'user', content: prompt }], modelInput });
    const id = `cmpl-rp-${randomId(12)}`;
    logUsage(out, { id, stream: body.stream, kind: 'completions' });
    return sendJson(res, 200, {
      id,
      object: 'text_completion',
      created: Math.floor(clock() / 1000),
      model: out.model,
      choices: [{ text: out.text, index: 0, logprobs: null, finish_reason: out.finishReason }],
      usage: out.usage,
      system_fingerprint: 'fp_rp_gateway',
      'x_river_pilot': { thread_id: out.result.threadId, outcome: out.result.outcome, effort: out.effort, usage_estimated: true },
    });
  }

  /** Ubah `input` Responses API → array messages Chat Completions. */
  function inputToMessages(input, instructions) {
    const messages = [];
    if (instructions) messages.push({ role: 'system', content: String(instructions) });
    if (typeof input === 'string') messages.push({ role: 'user', content: input });
    else if (Array.isArray(input)) {
      for (const item of input) {
        if (typeof item === 'string') {
          messages.push({ role: 'user', content: item });
          continue;
        }
        if (!item || typeof item !== 'object') continue;
        if (item.type === 'function_call_output') {
          messages.push({
            role: 'tool',
            tool_call_id: item.call_id ?? item.id ?? '',
            name: item.name ?? '',
            content: typeof item.output === 'string' ? item.output : JSON.stringify(item.output ?? ''),
          });
          continue;
        }
        if (item.type === 'function_call') {
          messages.push({
            role: 'assistant',
            content: '',
            tool_calls: [{ id: item.call_id ?? item.id ?? '', type: 'function', function: { name: item.name ?? '', arguments: typeof item.arguments === 'string' ? item.arguments : JSON.stringify(item.arguments ?? {}) } }],
          });
          continue;
        }
        if (item.role) {
          messages.push({
            role: item.role === 'developer' ? 'system' : String(item.role),
            content: contentText(item.content ?? item.text ?? ''),
            ...(item.name ? { name: item.name } : {}),
            ...(item.tool_calls ? { tool_calls: item.tool_calls } : {}),
          });
        }
      }
    } else if (input && typeof input === 'object' && input.role) {
      messages.push({ role: input.role === 'developer' ? 'system' : String(input.role), content: contentText(input.content ?? '') });
    }
    if (!messages.some((m) => m.role === 'user')) messages.push({ role: 'user', content: '' });
    return messages;
  }

  function responsePayload(out, id, createdAt) {
    const output = [];
    if (out.toolCalls) {
      for (const call of out.toolCalls) {
        output.push({
          id: `fc_${randomId(9)}`,
          type: 'function_call',
          status: 'completed',
          call_id: call.id,
          name: call.function.name,
          arguments: call.function.arguments,
        });
      }
    } else {
      output.push({
        id: `msg_${randomId(9)}`,
        type: 'message',
        status: 'completed',
        role: 'assistant',
        content: out.text ? [{ type: 'output_text', text: out.text, annotations: [] }] : [],
      });
    }
    const incomplete = out.result.outcome === 'timeout';
    return {
      id,
      object: 'response',
      created_at: createdAt,
      status: incomplete ? 'incomplete' : 'completed',
      error: null,
      incomplete_details: incomplete ? { reason: 'max_output_tokens' } : null,
      instructions: null,
      model: out.model,
      output,
      output_text: out.toolCalls ? '' : out.text,
      parallel_tool_calls: true,
      temperature: 1,
      top_p: 1,
      max_output_tokens: out.maxTokens || null,
      previous_response_id: null,
      store: false,
      usage: {
        input_tokens: out.usage.prompt_tokens,
        input_tokens_details: { cached_tokens: out.usage.prompt_tokens_details.cached_tokens },
        output_tokens: out.usage.completion_tokens,
        output_tokens_details: { reasoning_tokens: out.usage.completion_tokens_details.reasoning_tokens },
        total_tokens: out.usage.total_tokens,
      },
      x_river_pilot: {
        thread_id: out.result.threadId,
        outcome: out.result.outcome,
        effort: out.effort,
        usage_estimated: true,
      },
    };
  }

  function sseResponses(res, out, payload) {
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
    });
    let seq = 0;
    const send = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, sequence_number: seq++, ...data })}\n\n`);
    send('response.created', { response: { ...payload, status: 'in_progress', output: [] } });
    if (out.toolCalls) {
      for (const item of payload.output) send('response.output_item.added', { output_index: 0, item });
      for (const item of payload.output) send('response.output_item.done', { output_index: 0, item });
    } else {
      send('response.output_item.added', { output_index: 0, item: payload.output[0] });
      if (out.text) send('response.output_text.delta', { item_id: payload.output[0].id, output_index: 0, content_index: 0, delta: out.text });
      send('response.output_item.done', { output_index: 0, item: payload.output[0] });
    }
    send('response.completed', { response: payload });
    res.end();
  }

  async function handleResponses(req, res) {
    const raw = await readBody(req);
    const parsed = parseJsonSafe(raw);
    if (!parsed || typeof parsed !== 'object') return openaiError(res, 400, 'body harus JSON yang valid');
    const body = withHeaderHints(req, parsed);
    const messages = inputToMessages(body.input ?? body.messages, body.instructions);
    const rp = body.rp && typeof body.rp === 'object' ? body.rp : {};
    const modelInput = typeof body.model === 'string' ? body.model.trim() : '';
    const out = await run({ body, rp, messages, modelInput, isResponses: true });
    const id = `resp_${randomId(12)}`;
    const payload = responsePayload(out, id, Math.floor(clock() / 1000));
    logUsage(out, { id, stream: body.stream, kind: 'responses' });
    if (body.stream) return sseResponses(res, out, payload);
    return sendJson(res, 200, payload);
  }

  async function listModels() {
    const res2 = await harness.models();
    const list = Array.isArray(res2.json?.models) ? res2.json.models : [];
    const created = Math.floor(clock() / 1000);
    const data = list.map((m) => ({
      id: m.id,
      object: 'model',
      created,
      owned_by: m.owner ?? m.provider ?? 'river-pilot',
      provider: m.provider,
      api: m.api,
      efforts: m.efforts,
      context_window: m.contextWindow ?? m.context_window ?? null,
      badge: m.offer?.badge ?? null,
    }));
    if (gateway.defaultModel && !data.some((d) => d.id === gateway.defaultModel)) {
      data.unshift({ id: gateway.defaultModel, object: 'model', created, owned_by: 'river-pilot' });
    }
    return data;
  }

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      const pathname = url.pathname.replace(/\/+$/, '') || '/';

      if (req.method === 'OPTIONS') {
        res.writeHead(204, {
          'access-control-allow-origin': '*',
          'access-control-allow-headers': 'authorization, content-type, x-rp-thread, x-conversation-id',
          'access-control-allow-methods': 'GET, POST, OPTIONS',
        });
        return res.end();
      }
      if (req.method === 'GET' && (pathname === '/health' || pathname === '/v1/health')) {
        return sendJson(res, 200, {
          status: 'ok',
          service: 'river-cli-api gateway',
          thread: gateway.thread,
          thread_mode: gateway.threadMode,
          efforts: EFFORT_LEVELS,
          endpoints: ['/v1/chat/completions', '/v1/responses', '/v1/completions', '/v1/models', '/v1/usage', '/v1/threads'],
        });
      }
      if (!pathname.startsWith('/v1/')) return openaiError(res, 404, `rute tidak dikenal: ${req.method} ${url.pathname}`);

      if (!authorized(req)) {
        res.setHeader('www-authenticate', 'Bearer realm="rp-gateway"');
        return openaiError(res, 401, 'kunci API salah atau tidak ada', 'authentication_error', 'invalid_api_key');
      }

      if (req.method === 'GET' && pathname === '/v1/models') {
        return sendJson(res, 200, { object: 'list', data: await listModels() });
      }
      if (req.method === 'GET' && pathname.startsWith('/v1/models/')) {
        const wanted = decodeURIComponent(pathname.slice('/v1/models/'.length));
        const found = (await listModels()).find((m) => m.id === wanted);
        if (!found) return openaiError(res, 404, `model tidak ditemukan: ${wanted}`, 'invalid_request_error', 'model_not_found', 'model');
        return sendJson(res, 200, found);
      }
      if (req.method === 'GET' && pathname === '/v1/usage') {
        return sendJson(res, 200, { object: 'usage.summary', ...usageLog.summary() });
      }
      if (req.method === 'GET' && pathname === '/v1/threads') {
        const list = await harness.threadList({});
        return sendJson(res, 200, { object: 'list', data: Array.isArray(list.json) ? list.json : [], map: threadMap.load() });
      }
      if (req.method === 'POST' && pathname === '/v1/chat/completions') return await handleChatCompletions(req, res);
      if (req.method === 'POST' && pathname === '/v1/responses') return await handleResponses(req, res);
      if (req.method === 'POST' && pathname === '/v1/completions') return await handleCompletions(req, res);
      return openaiError(res, 404, `rute tidak dikenal: ${req.method} ${url.pathname}`);
    } catch (e) {
      if (!res.headersSent) {
        return openaiError(
          res,
          e.statusCode ?? 500,
          e.message ?? 'kesalahan internal',
          e.kind === 'upstream' ? 'upstream_error' : e.kind === 'invalid_request' ? 'invalid_request_error' : 'server_error',
          null,
          e.param ?? null,
        );
      }
      try {
        res.end();
      } catch {
        /* sudah ditutup */
      }
    }
  });

  server.usageLog = usageLog;
  server.threadMap = threadMap;
  server.gateway = gateway;
  return server;
}
