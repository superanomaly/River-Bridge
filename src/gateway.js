// Gateway OpenAI-compatible di atas Harness River Pilot.
//   POST /v1/chat/completions   POST /v1/responses   POST /v1/completions
//   GET  /v1/models             GET  /v1/models/:id  GET  /v1/usage
//   GET  /v1/threads            GET  /health
// Dipakai: `rp serve [--port 8787] [--host 127.0.0.1]`.
//
// Semua state (config, peta percakapan, catatan token) berada di folder kerja: `.rp/`.
//
// Keamanan (K-1/T-1): kunci API wajib kecuali `allowNoAuth` eksplisit; Host dan Origin
// divalidasi; POST wajib `content-type: application/json`; CORS hanya untuk origin yang
// diizinkan; `thread_id`/`cwd`/flag harness dibatasi.

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

import { statePath } from './config.js';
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

/** Alias effort → level baku; `null` bila tidak dikenal (dulu diteruskan apa adanya = bug T-4). */
export function mapEffort(value) {
  if (value === undefined || value === null || value === '') return undefined;
  const key = String(value).toLowerCase();
  return EFFORT_MAP[key] ?? null;
}

/** Level effort terdekat yang didukung model (mis. medium → high bila model hanya low/high/max). */
export function nearestEffort(requested, supported = []) {
  const list = (Array.isArray(supported) ? supported : []).filter((e) => EFFORT_LEVELS.includes(e));
  if (!list.length) return requested;
  if (list.includes(requested)) return requested;
  const idx = EFFORT_LEVELS.indexOf(requested);
  if (idx < 0) return requested;
  const byOrder = (a, b) => EFFORT_LEVELS.indexOf(a) - EFFORT_LEVELS.indexOf(b);
  const higher = list.filter((e) => EFFORT_LEVELS.indexOf(e) >= idx).sort(byOrder);
  if (higher.length) return higher[0];
  return list.slice().sort(byOrder).pop();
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
  if (typeof value === 'string') return mapEffort(value) ?? undefined;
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
  if (effort !== undefined) return mapEffort(effort) ?? undefined;
  return undefined;
}

/** Nilai effort eksplisit mentah dari body (sebelum pemetaan). */
function rawEffort(body = {}, rp = {}) {
  const reasoning = body.reasoning;
  return body.reasoning_effort ?? (reasoning && typeof reasoning === 'object' ? reasoning.effort : reasoning) ?? rp.effort;
}

/**
 * Effort final untuk satu permintaan:
 *   reasoning_effort / reasoning.effort / rp.effort (eksplisit) menang,
 *   lalu thinking / reasoning.enabled sebagai fallback.
 */
export function resolveEffort(body = {}, rp = {}) {
  const mapped = mapEffort(rawEffort(body, rp));
  if (mapped) return mapped;
  return effortFromThinking(body.thinking) ?? effortFromThinking(body.reasoning) ?? undefined;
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
 * Role `developer` diperlakukan sama seperti `system` (T-5).
 */
export function buildPrompt(messages = [], { includeSystem = true, tools = [], toolChoice = null, maxOutputTokens = 0 } = {}) {
  const isSystem = (m) => m && (m.role === 'system' || m.role === 'developer');
  const system = messages.filter(isSystem).map((m) => contentText(m.content)).filter(Boolean);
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

/**
 * Cari JSON tool call di balasan model (M-2).
 * Hanya menerima balasan yang SELURUHNYA JSON, atau satu blok ```json``` yang menutupi
 * seluruh balasan — tidak lagi memotong sembarang `{...}` di tengah teks (sumber false positive).
 */
export function parseToolCalls(text, toolNames = []) {
  const raw = String(text ?? '').trim();
  if (!raw || !raw.includes('{')) return null;
  const candidates = [raw];
  const fence = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(raw);
  if (fence) candidates.push(fence[1].trim());

  for (const candidate of candidates) {
    let parsed;
    try {
      parsed = JSON.parse(candidate);
    } catch {
      continue;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue;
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
      if (typeof args !== 'string') {
        args = JSON.stringify(args ?? {});
      } else {
        // argumen harus JSON yang valid (objek) agar tidak diteruskan sebagai string rusak
        try {
          const parsedArgs = JSON.parse(args);
          if (parsedArgs === null || typeof parsedArgs !== 'object') continue;
        } catch {
          continue;
        }
      }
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

/** Potong teks agar muat dalam anggaran token (±4 karakter/token), tanpa memutus pasangan surrogate. */
export function truncateToTokens(text, maxTokens) {
  const s = String(text ?? '');
  const limit = Math.max(1, Number(maxTokens) || 0) * 4;
  if (!s) return { text: '', truncated: false };
  if (s.length <= limit) return { text: s, truncated: false };
  let cutLen = limit;
  const lastCode = s.charCodeAt(cutLen - 1);
  if (lastCode >= 0xd800 && lastCode <= 0xdbff) cutLen -= 1; // jangan potong di tengah emoji/surrogate
  let cut = s.slice(0, cutLen);
  const nl = cut.lastIndexOf('\n');
  const sp = cut.lastIndexOf(' ');
  if (nl > limit * 0.6) cut = cut.slice(0, nl);
  else if (sp > limit * 0.6) cut = cut.slice(0, sp);
  return { text: cut, truncated: true };
}

/**
 * Buang pesan lama agar prompt muat dalam context_window (M-3).
 * - system/developer dipertahankan lebih dulu; bila sendiri melebihi anggaran, dipotong dengan penanda.
 * - pesan terakhir selalu disertakan; bila terlalu panjang, dipotong (bukan dibiarkan melebihi anggaran).
 */
export function trimMessages(messages = [], maxPromptTokens = 0) {
  const budget = Number(maxPromptTokens) || 0;
  if (budget <= 0 || !Array.isArray(messages)) return messages;
  const isSystem = (m) => m.role === 'system' || m.role === 'developer';
  const cost = (m) => estimateTokens(contentText(m.content)) + (m.tool_calls ? estimateTokens(JSON.stringify(m.tool_calls)) : 0) + 4;
  const system = messages.filter((m) => m && isSystem(m));
  const rest = messages.filter((m) => m && !isSystem(m));
  const out = [];
  let used = 0;

  // Sisakan ruang minimal untuk pesan terakhir.
  const sysBudget = Math.max(0, budget - (rest.length ? 24 : 0));
  for (const m of system) {
    const c = cost(m);
    if (used + c <= sysBudget) {
      out.push(m);
      used += c;
      continue;
    }
    const room = Math.max(0, Math.floor((sysBudget - used - 4) / 1));
    if (room > 4) {
      const cut = truncateToTokens(contentText(m.content), room);
      const trimmedSys = { ...m, content: `${cut.text}\n[sistem dipotong]` };
      out.push(trimmedSys);
      used += cost(trimmedSys);
    }
    // ruang untuk system habis: sisa system dibuang
  }

  const kept = [];
  for (let i = rest.length - 1; i >= 0; i--) {
    const m = rest[i];
    const c = cost(m);
    if (kept.length === 0) {
      // pesan terakhir: selalu disertakan, dipotong bila melebihi sisa anggaran
      const room = Math.max(4, budget - used - 4);
      if (c > room) {
        const cut = truncateToTokens(contentText(m.content), room);
        const trimmedLast = { ...m, content: `${cut.text}\n[dipotong]` };
        kept.unshift(trimmedLast);
        used += cost(trimmedLast);
      } else {
        kept.unshift(m);
        used += c;
      }
      continue;
    }
    if (used + c > budget) break;
    used += c;
    kept.unshift(m);
  }
  return [...out, ...kept];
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
  constructor(file, { maxBytes = 10 * 1024 * 1024 } = {}) {
    this.file = file;
    this.maxBytes = Number(maxBytes) > 0 ? Number(maxBytes) : 10 * 1024 * 1024;
  }

  /** Rotasi sederhana: file aktif dipindah ke `<file>.1` bila penambahan berikutnya akan melewati maxBytes (M-8). */
  rotate(incoming = 0) {
    try {
      const st = fs.statSync(this.file);
      if (st.size + incoming <= this.maxBytes) return false;
      fs.renameSync(this.file, `${this.file}.1`);
      return true;
    } catch {
      return false;
    }
  }

  append(entry) {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const line = `${JSON.stringify(entry)}\n`;
    this.rotate(Buffer.byteLength(line, 'utf8'));
    fs.appendFileSync(this.file, line, 'utf8');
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

  summary(rows = null) {
    return UsageLog.summarize(rows ?? this.entries());
  }

  static summarize(rows = []) {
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

function openaiError(res, status, message, type = 'invalid_request_error', code = null, param = null, extra = {}) {
  sendJson(res, status, { error: { message, type, param, code }, ...extra });
}

const MAX_BODY_BYTES = 10 * 1024 * 1024;
const HARD_BODY_BYTES = 64 * 1024 * 1024;

async function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let tooLarge = false;
    let hardStopped = false;
    req.on('data', (c) => {
      size += c.length;
      if (size > HARD_BODY_BYTES) {
        hardStopped = true;
        reject(Object.assign(new Error('body terlalu besar'), { statusCode: 413, code: 'request_too_large' }));
        req.destroy();
        return;
      }
      if (size > MAX_BODY_BYTES) {
        tooLarge = true; // tetap konsumsi (drain) agar respons 413 JSON bisa terkirim
        chunks.length = 0;
        return;
      }
      if (!tooLarge) chunks.push(c);
    });
    req.on('end', () => {
      if (hardStopped) return;
      if (tooLarge) {
        reject(Object.assign(new Error(`body melebihi batas ${MAX_BODY_BYTES} byte`), { statusCode: 413, code: 'request_too_large' }));
        return;
      }
      resolve(Buffer.concat(chunks).toString('utf8'));
    });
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

/** Tulis file JSON secara atomik (temp + rename) agar tidak korup saat dua proses menulis (M-1/M-11). */
function writeJsonAtomic(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  try {
    fs.chmodSync(tmp, 0o600);
  } catch {
    /* Windows: chmod tidak berlaku penuh */
  }
  fs.renameSync(tmp, file);
}

/** Peta percakapan → thread, disimpan di `.rp/gateway-threads.json`. */
export class ThreadMap {
  constructor(file, { maxEntries = 5000 } = {}) {
    this.file = file;
    this.maxEntries = Number(maxEntries) > 0 ? Number(maxEntries) : 5000;
    this._data = null;
    this._mtime = 0;
  }

  load() {
    try {
      const st = fs.statSync(this.file);
      if (this._data && st.mtimeMs === this._mtime) return this._data;
      const parsed = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      this._data = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
      this._mtime = st.mtimeMs;
      return this._data;
    } catch {
      this._data ??= {};
      return this._data;
    }
  }

  snapshot() {
    return { ...this.load() };
  }

  get(key) {
    return this.load()[key] ?? null;
  }

  hasKey(key) {
    return key in this.load();
  }

  hasThread(threadId) {
    return Object.values(this.load()).includes(threadId);
  }

  set(key, threadId) {
    const data = { ...this.load(), [key]: threadId };
    const keys = Object.keys(data);
    if (keys.length > this.maxEntries) {
      for (const k of keys.slice(0, keys.length - this.maxEntries)) delete data[k];
    }
    writeJsonAtomic(this.file, data);
    this._data = data;
    try {
      this._mtime = fs.statSync(this.file).mtimeMs;
    } catch {
      /* biarkan */
    }
    return threadId;
  }

  remove(key) {
    const data = this.load();
    if (!(key in data)) return;
    const next = { ...data };
    delete next[key];
    writeJsonAtomic(this.file, next);
    this._data = next;
    try {
      this._mtime = fs.statSync(this.file).mtimeMs;
    } catch {
      /* biarkan */
    }
  }

  /** Buang entri yang thread-nya sudah tidak ada di daftar thread aktif. */
  prune(existingIds = []) {
    const keep = new Set(existingIds);
    const data = this.load();
    const next = {};
    let removed = 0;
    for (const [k, v] of Object.entries(data)) {
      if (keep.has(v)) next[k] = v;
      else removed += 1;
    }
    if (removed) {
      writeJsonAtomic(this.file, next);
      this._data = next;
    }
    return removed;
  }
}

const CORE_MODEL = /^(rp|river-pilot|openai-gateway)$/i;

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]', '0.0.0.0']);

function hostOnly(hostHeader) {
  if (!hostHeader) return '';
  let h = String(hostHeader).trim().toLowerCase();
  if (h.startsWith('[')) return h.slice(0, h.indexOf(']') + 1);
  const i = h.lastIndexOf(':');
  if (i > 0) h = h.slice(0, i);
  return h;
}

// ------------------------------------------------------------- gateway -- //

/**
 * Buat server gateway. Semua ketergantungan dapat disuntik untuk pengujian.
 * @param {object} opts
 * @param {object} opts.harness   instans Harness (atau stub)
 * @param {object} [opts.config]  config rp
 * @param {string} [opts.apiKey]  kunci Bearer yang diwajibkan
 * @param {boolean} [opts.allowNoAuth] izin eksplisit menjalankan tanpa auth (default false)
 * @param {number} [opts.defaultTimeoutSecs]
 */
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
  const gateway = {
    thread: config.gatewayThread || 'OpenAI Gateway',
    // per-request: tiap permintaan tanpa `user`/conversation_id dapat thread sendiri (paralel).
    // per-user: satu thread per `user` (atau per permintaan bila tanpa user). shared: satu thread bersama.
    threadMode: ['per-request', 'per-user', 'shared'].includes(config.gatewayThreadMode) ? config.gatewayThreadMode : 'per-request',
    placementAfter: config.gatewayThreadPlacement === undefined ? 'backlog' : config.gatewayThreadPlacement,
    cwd: config.gatewayCwd || '',
    allowedCwds: Array.isArray(config.gatewayAllowedCwds) ? config.gatewayAllowedCwds : [],
    allowOverrides: Boolean(config.gatewayAllowOverrides),
    allowExternalThreads: Boolean(config.gatewayAllowExternalThreads),
    allowedOrigins: Array.isArray(config.gatewayAllowedOrigins) ? config.gatewayAllowedOrigins : [],
    allowedHosts: Array.isArray(config.gatewayAllowedHosts) ? config.gatewayAllowedHosts.map((h) => String(h).toLowerCase()) : [],
    worktree: Boolean(config.gatewayWorktree),
    flags: Array.isArray(config.gatewayFlags) ? config.gatewayFlags : [],
    defaultModel: config.gatewayModel || config.defaultModel || '',
    defaultEffort: config.gatewayEffort || config.defaultEffort || '',
    defaultContextWindow: Number(config.gatewayContextWindow) > 0 ? Number(config.gatewayContextWindow) : 0,
    defaultMaxTokens: Number(config.gatewayMaxTokens) > 0 ? Number(config.gatewayMaxTokens) : 0,
    timeoutSecs: Number(defaultTimeoutSecs ?? config.gatewayTimeoutSecs ?? 300) || 300,
    rateLimitPerMin: Number.isFinite(Number(config.gatewayRateLimitPerMin)) ? Math.max(0, Number(config.gatewayRateLimitPerMin)) : 120,
    maxConcurrent: Number(config.gatewayMaxConcurrent) > 0 ? Number(config.gatewayMaxConcurrent) : 64,
    usageLog: config.usageLog !== false,
    noAuth: Boolean(allowNoAuth && !apiKey),
  };
  const mapFile = threadMapFile || statePath('gateway-threads.json');
  const threadMap = new ThreadMap(mapFile);
  const usageLog = new UsageLog(usageLogFile || statePath('usage.jsonl'));
  const locks = new Map(); // lockId → promise chain
  const threadState = new Map(); // threadId → { model, effort, contextWindow }
  const busyUntil = new Map(); // threadId → timestamp (thread masih berjalan setelah wait timeout)
  const errors = []; // 50 error upstream terakhir (detail untuk debugging; tidak dikirim ke klien)
  const buckets = new Map(); // rate limit per klien
  let inFlight = 0;
  let modelsCache = null;
  let modelsAt = 0;
  const abortFlag = new WeakMap();

  function logUpstreamError(e, ref) {
    errors.push({ at: new Date(clock()).toISOString(), ref, message: String(e?.message ?? e).slice(0, 2000) });
    if (errors.length > 50) errors.shift();
  }

  /** Ambil beberapa kunci berurutan (urut stabil → bebas deadlock). */
  function withLocks(ids, fn) {
    const uniq = [...new Set(ids.filter(Boolean))].sort();
    const go = (i) => (i >= uniq.length ? fn() : withLock(uniq[i], () => go(i + 1)));
    return go(0);
  }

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
    if (gateway.noAuth) return true;
    const header = req.headers.authorization ?? req.headers.Authorization ?? '';
    const m = /^Bearer\s+(.+)$/i.exec(String(header));
    if (!m) return false;
    const given = Buffer.from(m[1].trim());
    const want = Buffer.from(String(apiKey));
    if (given.length !== want.length) return false;
    return crypto.timingSafeEqual(given, want);
  }

  function checkHost(req) {
    const host = hostOnly(req.headers.host);
    if (!host) return true; // HTTP/1.0 tanpa Host: hanya bisa dari lokal
    if (LOOPBACK_HOSTS.has(host)) return true;
    if (gateway.allowedHosts.includes(host)) return true;
    return false;
  }

  function originAllowed(origin) {
    if (origin === undefined) return { ok: true }; // bukan request browser
    const o = String(origin);
    if (!o || o === 'null') return { ok: false };
    if (gateway.allowedOrigins.includes('*')) return { ok: true, echo: o };
    if (gateway.allowedOrigins.includes(o)) return { ok: true, echo: o };
    return { ok: false };
  }

  function clientKey(req) {
    const ip = req.socket?.remoteAddress ?? 'local';
    if (gateway.noAuth) return `ip:${ip}`;
    return `key:${crypto.createHash('sha256').update(String(apiKey)).digest('hex').slice(0, 16)}:${ip}`;
  }

  function rateLimit(req) {
    if (!gateway.rateLimitPerMin) return { ok: true };
    const key = clientKey(req);
    const now = clock();
    const windowMs = 60_000;
    const hits = (buckets.get(key) ?? []).filter((t) => now - t < windowMs);
    if (hits.length >= gateway.rateLimitPerMin) {
      buckets.set(key, hits);
      const retryAfter = Math.max(1, Math.ceil((hits[0] + windowMs - now) / 1000));
      return { ok: false, retryAfter };
    }
    hits.push(now);
    buckets.set(key, hits);
    if (buckets.size > 10_000) buckets.clear();
    return { ok: true };
  }

  async function getModels({ refresh = false } = {}) {
    const now = clock();
    if (!refresh && modelsCache && now - modelsAt < 60_000) return modelsCache;
    let r;
    try {
      r = await harness.models();
    } catch {
      return modelsCache;
    }
    if (!r || !r.ok || !Array.isArray(r.json?.models)) return modelsCache;
    modelsCache = r.json.models;
    modelsAt = now;
    return modelsCache;
  }

  async function resolveRoute(modelInput, effort) {
    const wantsModel = modelInput && !CORE_MODEL.test(modelInput) ? modelInput : '';
    const model = wantsModel || gateway.defaultModel || '';
    let models = await getModels();
    let found = null;
    if (model && models) {
      found = models.find((m) => m.id === model) ?? null;
      if (!found && wantsModel) {
        models = await getModels({ refresh: true });
        found = models?.find((m) => m.id === model) ?? null;
        // Model yang diminta klien harus ada di daftar River Pilot (T-4).
        // Model bawaan config (gatewayModel) tidak diwajibkan terdaftar agar konfigurasi lokal tetap fleksibel.
        if (!found && models) {
          throw Object.assign(new Error(`model tidak ditemukan: ${model}`), {
            statusCode: 404,
            kind: 'invalid_request',
            code: 'model_not_found',
            param: 'model',
          });
        }
      }
    }
    const supported = Array.isArray(found?.efforts) && found.efforts.length ? found.efforts : null;
    let finalEffort = effort ? (supported ? nearestEffort(effort, supported) : effort) : undefined;
    if (!finalEffort && gateway.defaultEffort) {
      const mapped = mapEffort(gateway.defaultEffort) ?? gateway.defaultEffort;
      finalEffort = supported ? nearestEffort(mapped, supported) : mapped;
    }
    return { model, effort: finalEffort, explicitEffort: Boolean(effort) };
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

  /** Terapkan pengaturan thread (model/effort/context window) dalam satu panggilan (M-5). */
  async function applyThreadSettings(threadId, patch) {
    if (!patch || !Object.keys(patch).length) return;
    let r;
    try {
      r = await harness.setModel(threadId, patch);
    } catch (e) {
      r = { ok: false, stderr: e?.message ?? '' };
    }
    if (!r.ok) {
      const upstreamMsg = String(r.stderr?.trim() || r.json?.error || 'pengaturan thread ditolak model');
      if ('contextWindow' in patch) {
        throw Object.assign(new Error(upstreamMsg), { statusCode: 400, kind: 'invalid_request', param: 'context_window' });
      }
      throw Object.assign(new Error(upstreamMsg), { statusCode: 502, kind: 'upstream' });
    }
    const prev = threadState.get(threadId) ?? {};
    threadState.set(threadId, { ...prev, ...patch });
    if (threadState.size > 5000) threadState.delete(threadState.keys().next().value);
  }

  async function afterReply(threadId, { fresh, contextWindow }) {
    if (!fresh) return;
    // Thread baru: window diterapkan sekali; kegagalan TIDAK ditelan (M-5).
    if (contextWindow > 0) await applyThreadSettings(threadId, { contextWindow });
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

  async function assertThreadAllowed(threadHint) {
    if (!threadHint) return;
    if (gateway.allowExternalThreads) return;
    if (threadMap.hasThread(threadHint)) return;
    // Thread nyata di River Pilot juga sah (mis. dibuat manual oleh pengguna) (T-1).
    try {
      const list = await harness.threadList({});
      const threads = Array.isArray(list?.json) ? list.json : [];
      if (threads.some((t) => t && String(t.id) === String(threadHint))) return;
    } catch {
      /* daftar tidak tersedia → anggap tidak dikenal */
    }
    throw Object.assign(
      new Error('thread_id tidak dikenali gateway; aktifkan gatewayAllowExternalThreads untuk mengizinkan thread di luar peta'),
      { statusCode: 400, kind: 'invalid_request', param: 'thread_id' },
    );
  }

  function assertCwdAllowed(cwd) {
    if (cwd === undefined || cwd === null || cwd === '') return '';
    const wanted = String(cwd);
    if (!gateway.allowOverrides) {
      const base = gateway.cwd;
      const allowed = [];
      if (base) allowed.push(base);
      for (const c of gateway.allowedCwds) allowed.push(c);
      const resolved = path.resolve(wanted);
      const ok = allowed.some((a) => {
        const r = path.resolve(String(a));
        return resolved === r || resolved.startsWith(r + path.sep);
      });
      if (!ok) {
        throw Object.assign(new Error('rp.cwd tidak diizinkan (atur gatewayCwd / gatewayAllowedCwds)'), {
          statusCode: 400,
          kind: 'invalid_request',
          param: 'rp.cwd',
        });
      }
      return wanted;
    }
    return wanted;
  }

  function assertOverrides({ branch, worktree, flags }) {
    const used = Boolean(branch) || worktree !== undefined || (Array.isArray(flags) && flags.length);
    if (!used || gateway.allowOverrides) return { branch, worktree, flags };
    throw Object.assign(new Error('rp.branch / rp.worktree / rp.flags tidak diizinkan (aktifkan gatewayAllowOverrides)'), {
      statusCode: 400,
      kind: 'invalid_request',
      param: 'rp',
    });
  }

  /** Jalankan satu percakapan → balasan teks. */
  async function converse({ prompt, route, cwd, worktree, branch, flags, threadHint, user, conversationId, timeoutSecs, contextWindow, res }) {
    const key = conversationKey({ threadHint, user, conversationId });
    const windowTokens = Number(contextWindow) > 0 ? Number(contextWindow) : 0;

    // Resolusi thread dilakukan SEBELUM mengunci agar semua jalur ke thread yang sama memakai
    // kunci yang sama (M-1: dulu `key:user:x` dan `thread:<id>` bisa berjalan bersamaan).
    let knownThreadId = threadHint ? String(threadHint) : null;
    if (!knownThreadId && key) knownThreadId = threadMap.get(key);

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

      // Thread yang masih berjalan setelah timeout sebelumnya → tolak agar tidak tumpang tindih (M-6).
      if (threadId) {
        const until = busyUntil.get(threadId);
        if (until && clock() < until) {
          throw Object.assign(new Error(`thread ${threadId} masih berjalan sejak permintaan sebelumnya; coba lagi nanti`), {
            statusCode: 409,
            kind: 'invalid_request',
            code: 'thread_busy',
            param: 'thread_id',
            rpInfo: { thread_id: threadId },
          });
        }
        busyUntil.delete(threadId);
      }

      const spawn = async () => {
        const created = await createThread({ title: makeTitle(), model: route.model, effort: route.effort, cwd, worktree, branch, flags, prompt });
        threadId = created.threadId;
        requestId = created.requestId;
        fresh = true;
        threadState.set(threadId, { model: route.model || null, effort: route.effort || null, contextWindow: 0 });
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
        // Terapkan perubahan model/effort/window pada thread lama dalam satu panggilan (T-4/M-5).
        const state = threadState.get(threadId) ?? null;
        const patch = {};
        if (windowTokens > 0 && state?.contextWindow !== windowTokens) patch.contextWindow = windowTokens;
        if (route.model && state && state.model && state.model !== route.model) patch.model = route.model;
        if (route.effort && state && state.effort && state.effort !== route.effort) patch.effort = route.effort;
        if (!state && route.model) patch.model = route.model;
        if (!state && route.effort) patch.effort = route.effort;
        if (Object.keys(patch).length) await applyThreadSettings(threadId, patch);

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
        // Thread masih berjalan: tandai sibuk sampai batas timeout, dan bedakan dari `length` (M-6).
        busyUntil.set(threadId, clock() + Math.max(1000, limit * 1000));
        throw Object.assign(new Error(`thread ${threadId} belum selesai dalam ${limit} detik; thread masih berjalan di River Pilot`), {
          statusCode: 504,
          kind: 'timeout',
          code: 'gateway_timeout',
          rpInfo: { thread_id: threadId, request_id: requestId, outcome: 'timeout' },
        });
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

    // Semua jalur ke thread yang sama mengambil kunci yang sama (M-1): kunci percakapan DULU,
    // lalu kunci thread, diurutkan stabil agar tidak ada deadlock.
    const lockIds = [];
    if (key) lockIds.push(`key:${key}`);
    if (knownThreadId) lockIds.push(`thread:${knownThreadId}`);
    if (!lockIds.length) return work();
    return withLocks(lockIds, work);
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
  async function run({ body = {}, rp = {}, messages, modelInput, isResponses = false, res = null }) {
    const explicitRaw = rawEffort(body, rp);
    if (explicitRaw !== undefined && explicitRaw !== null && explicitRaw !== '' && mapEffort(explicitRaw) === null) {
      throw Object.assign(new Error(`nilai reasoning_effort tidak dikenal: ${String(explicitRaw)}`), {
        statusCode: 400,
        kind: 'invalid_request',
        param: 'reasoning_effort',
      });
    }
    const effortRequested = resolveEffort(body, rp);
    const route = await resolveRoute(modelInput, effortRequested);
    const model = route.model;
    const effort = route.effort;

    const maxTokensRaw = body.max_completion_tokens ?? body.max_tokens ?? body.max_output_tokens ?? rp.max_tokens ?? rp.maxOutputTokens ?? gateway.defaultMaxTokens;
    const maxTokensNum = Number(maxTokensRaw);
    if (maxTokensRaw !== undefined && maxTokensRaw !== null && maxTokensRaw !== 0 && (!Number.isFinite(maxTokensNum) || maxTokensNum < 0 || !Number.isInteger(maxTokensNum))) {
      throw Object.assign(new Error('max_tokens harus bilangan bulat >= 0'), { statusCode: 400, kind: 'invalid_request', param: 'max_tokens' });
    }
    const maxTokens = Number.isInteger(maxTokensNum) && maxTokensNum > 0 ? maxTokensNum : 0;

    const cwRaw = body.context_window ?? body.contextWindow ?? body.max_context_tokens ?? rp.contextWindow ?? rp.context_window ?? gateway.defaultContextWindow;
    const cwNum = Number(cwRaw);
    if (cwRaw !== undefined && cwRaw !== null && cwRaw !== 0 && (!Number.isFinite(cwNum) || cwNum < 0 || !Number.isInteger(cwNum))) {
      throw Object.assign(new Error('context_window harus bilangan bulat >= 0'), { statusCode: 400, kind: 'invalid_request', param: 'context_window' });
    }
    const contextWindow = Number.isInteger(cwNum) && cwNum > 0 ? cwNum : 0;

    let tools = normalizeTools(body);
    const toolChoice = normalizeToolChoice(body);
    if (Array.isArray(body.tools) && body.tools.length && !tools.length && !isResponses) {
      // tools dikirim tapi tidak satu pun berbentuk fungsi yang dikenali
      throw Object.assign(new Error('field "tools" tidak memuat definisi fungsi yang valid (butuh type:"function" + name/parameters)'), { statusCode: 400, param: 'tools' });
    }
    if (toolChoice === 'none') tools = [];
    if (toolChoice && typeof toolChoice === 'object' && toolChoice.name && !tools.some((t) => t.name === toolChoice.name)) {
      throw Object.assign(new Error(`tool_choice menunjuk alat tidak dikenal: ${toolChoice.name}`), { statusCode: 400, kind: 'invalid_request', param: 'tool_choice' });
    }

    // Sisakan ruang untuk keluaran (M-3): budget prompt = context_window − max_tokens.
    const promptBudget = contextWindow > 0 ? Math.max(1, contextWindow - maxTokens) : 0;
    const budgetMessages = promptBudget > 0 ? trimMessages(messages, promptBudget) : messages;
    const prompt = buildPrompt(budgetMessages, { includeSystem: true, tools, toolChoice, maxOutputTokens: maxTokens });
    if (!prompt.trim()) {
      throw Object.assign(new Error('tidak ada pesan pengguna'), { statusCode: 400, param: 'messages' });
    }

    const threadHint = body.thread_id || body.thread || rp.thread || '';
    await assertThreadAllowed(threadHint ? String(threadHint) : '');
    const cwd = assertCwdAllowed(rp.cwd);
    const { branch, worktree, flags } = assertOverrides({ branch: rp.branch, worktree: rp.worktree, flags: rp.flags });
    const user = body.user && String(body.user) !== 'anonymous' ? String(body.user) : '';
    const conversationId = body.conversation_id || body.conversationId || rp.conversation || '';
    const timeoutSecs = body.timeout ?? rp.timeout ?? undefined;
    const startedAt = new Date(clock()).toISOString();
    const t0 = clock();

    let result = await converse({
      prompt,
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
      res,
    });

    let toolCalls = tools.length ? parseToolCalls(result.reply, tools.map((t) => t.name)) : null;

    // tool_choice required / nama tertentu ditegakkan (M-2): satu percobaan ulang, lalu 422.
    const mustCall = toolChoice === 'required' || (toolChoice && typeof toolChoice === 'object');
    if (mustCall && tools.length && !toolCalls && result.outcome !== 'needs_you') {
      const wanted = typeof toolChoice === 'object' ? toolChoice.name : null;
      const reminder = wanted
        ? `Panggil alat "${wanted}" sekarang. Balas HANYA dengan JSON satu baris: {"tool_calls":[{"name":"${wanted}","arguments":{...}}]}`
        : 'Anda wajib memanggil minimal satu alat sekarang. Balas HANYA dengan JSON satu baris: {"tool_calls":[{"name":"<nama>","arguments":{...}}]}';
      result = await converse({
        prompt: reminder,
        route,
        cwd,
        worktree,
        branch,
        flags,
        threadHint: result.threadId,
        user,
        conversationId: conversationId ? String(conversationId) : '',
        timeoutSecs,
        contextWindow: 0,
        res,
      });
      toolCalls = parseToolCalls(result.reply, tools.map((t) => t.name));
      if (!toolCalls) {
        throw Object.assign(new Error('model tidak memanggil alat yang diwajibkan tool_choice'), {
          statusCode: 422,
          kind: 'invalid_request',
          code: 'tool_call_required',
          param: 'tool_choice',
          rpInfo: { thread_id: result.threadId },
        });
      }
    }
    if (toolCalls && toolChoice && typeof toolChoice === 'object' && toolChoice.name) {
      toolCalls = toolCalls.filter((c) => c.function.name === toolChoice.name);
      if (!toolCalls.length) toolCalls = null;
    }

    const durationMs = clock() - t0;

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
    // Usage dihitung dari balasan penuh (bukan teks terpotong) agar tidak under-report (M-4).
    const usage = usageFrom({ prompt, reply: result.reply || text, reasoning: reasoningText });
    const finishReason = toolCalls ? 'tool_calls' : truncated ? 'length' : 'stop';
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
      x_river_pilot: {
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

  function beginSse(res) {
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });
    if (typeof res.flushHeaders === 'function') res.flushHeaders();
  }

  function heartbeat(res, ms = 15_000) {
    const t = setInterval(() => {
      try {
        if (!res.writableEnded) res.write(': ping\n\n');
      } catch {
        /* koneksi sudah ditutup */
      }
    }, ms);
    t.unref?.();
    return t;
  }

  function sseError(res, e) {
    const payload = {
      error: {
        message: e?.message ?? 'kesalahan internal',
        type: e?.kind === 'upstream' ? 'upstream_error' : e?.kind === 'timeout' ? 'timeout_error' : e?.kind === 'invalid_request' ? 'invalid_request_error' : 'server_error',
        code: e?.code ?? null,
        param: e?.param ?? null,
      },
    };
    try {
      res.write(`data: ${JSON.stringify(payload)}\n\n`);
      res.write('data: [DONE]\n\n');
      res.end();
    } catch {
      /* sudah tertutup */
    }
  }

  function sseChat(res, out, completion, { includeUsage = false } = {}) {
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

  async function readJsonBody(req, res, pathname, method) {
    let raw;
    try {
      raw = await readBody(req);
    } catch (e) {
      openaiError(res, e.statusCode ?? 400, e.message, 'invalid_request_error', e.code ?? null);
      return null;
    }
    const parsed = parseJsonSafe(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      openaiError(res, 400, 'body harus JSON yang valid');
      return null;
    }
    return parsed;
  }

  async function handleChatCompletions(req, res) {
    const parsed = await readJsonBody(req, res);
    if (!parsed) return;
    const body = withHeaderHints(req, parsed);
    const messages = Array.isArray(body.messages) ? body.messages : null;
    if (!messages) return openaiError(res, 400, 'field "messages" wajib berupa array');
    const rp = body.rp && typeof body.rp === 'object' ? body.rp : {};
    const modelInput = typeof body.model === 'string' ? body.model.trim() : '';
    if (body.stream) {
      beginSse(res);
      const hb = heartbeat(res);
      try {
        const out = await run({ body, rp, messages, modelInput });
        if (res.writableEnded || res.destroyed) return;
        const completion = buildCompletion(out);
        logUsage(out, { id: completion.id, stream: true, kind: 'chat.completions' });
        sseChat(res, out, completion, { includeUsage: Boolean(body.stream_options?.include_usage) });
      } catch (e) {
        sseError(res, e);
      } finally {
        clearInterval(hb);
      }
      return;
    }
    const out = await run({ body, rp, messages, modelInput });
    const completion = buildCompletion(out);
    logUsage(out, { id: completion.id, stream: false, kind: 'chat.completions' });
    return sendJson(res, 200, completion);
  }

  async function handleCompletions(req, res) {
    const parsed = await readJsonBody(req, res);
    if (!parsed) return;
    const body = withHeaderHints(req, parsed);
    const prompt = typeof body.prompt === 'string' ? body.prompt : Array.isArray(body.prompt) ? body.prompt.join('\n') : '';
    if (!prompt.trim()) return openaiError(res, 400, 'field "prompt" wajib diisi');
    const rp = body.rp && typeof body.rp === 'object' ? body.rp : {};
    const modelInput = typeof body.model === 'string' ? body.model.trim() : '';
    if (body.stream) {
      // T-6: /v1/completions sekarang benar-benar SSE saat stream:true.
      beginSse(res);
      const hb = heartbeat(res);
      try {
        const out = await run({ body, rp, messages: [{ role: 'user', content: prompt }], modelInput });
        if (res.writableEnded || res.destroyed) return;
        const id = `cmpl-rp-${randomId(12)}`;
        logUsage(out, { id, stream: true, kind: 'completions' });
        const created = Math.floor(clock() / 1000);
        const base = { id, object: 'text_completion', created, model: out.model, system_fingerprint: 'fp_rp_gateway' };
        if (out.text) res.write(`data: ${JSON.stringify({ ...base, choices: [{ text: out.text, index: 0, logprobs: null, finish_reason: null }] })}\n\n`);
        res.write(`data: ${JSON.stringify({ ...base, choices: [{ text: '', index: 0, logprobs: null, finish_reason: out.finishReason }], usage: out.usage })}\n\n`);
        res.write('data: [DONE]\n\n');
        res.end();
      } catch (e) {
        sseError(res, e);
      } finally {
        clearInterval(hb);
      }
      return;
    }
    const out = await run({ body, rp, messages: [{ role: 'user', content: prompt }], modelInput });
    const id = `cmpl-rp-${randomId(12)}`;
    logUsage(out, { id, stream: false, kind: 'completions' });
    return sendJson(res, 200, {
      id,
      object: 'text_completion',
      created: Math.floor(clock() / 1000),
      model: out.model,
      choices: [{ text: out.text, index: 0, logprobs: null, finish_reason: out.finishReason }],
      usage: out.usage,
      system_fingerprint: 'fp_rp_gateway',
      x_river_pilot: { thread_id: out.result.threadId, outcome: out.result.outcome, effort: out.effort, usage_estimated: true },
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
            role: String(item.role),
            content: contentText(item.content ?? item.text ?? ''),
            ...(item.name ? { name: item.name } : {}),
            ...(item.tool_calls ? { tool_calls: item.tool_calls } : {}),
          });
        }
      }
    } else if (input && typeof input === 'object' && input.role) {
      messages.push({ role: String(input.role), content: contentText(input.content ?? '') });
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
        status: out.truncated ? 'incomplete' : 'completed',
        role: 'assistant',
        content: out.text ? [{ type: 'output_text', text: out.text, annotations: [] }] : [],
      });
    }
    // T-6: status incomplete juga untuk balasan yang terpotong max_output_tokens.
    const incomplete = Boolean(out.truncated);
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
        ...(out.truncated ? { truncated: true } : {}),
        usage_estimated: true,
      },
    };
  }

  function sseResponses(res, out, payload) {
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
    send(payload.status === 'incomplete' ? 'response.incomplete' : 'response.completed', { response: payload });
    res.end();
  }

  async function handleResponses(req, res) {
    const parsed = await readJsonBody(req, res);
    if (!parsed) return;
    const body = withHeaderHints(req, parsed);
    const messages = inputToMessages(body.input ?? body.messages, body.instructions);
    const rp = body.rp && typeof body.rp === 'object' ? body.rp : {};
    const modelInput = typeof body.model === 'string' ? body.model.trim() : '';
    if (body.stream) {
      beginSse(res);
      const hb = heartbeat(res);
      try {
        const out = await run({ body, rp, messages, modelInput, isResponses: true });
        if (res.writableEnded || res.destroyed) return;
        const id = `resp_${randomId(12)}`;
        const payload = responsePayload(out, id, Math.floor(clock() / 1000));
        logUsage(out, { id, stream: true, kind: 'responses' });
        sseResponses(res, out, payload);
      } catch (e) {
        sseError(res, e);
      } finally {
        clearInterval(hb);
      }
      return;
    }
    const out = await run({ body, rp, messages, modelInput, isResponses: true });
    const id = `resp_${randomId(12)}`;
    const payload = responsePayload(out, id, Math.floor(clock() / 1000));
    logUsage(out, { id, stream: false, kind: 'responses' });
    return sendJson(res, 200, payload);
  }

  async function listModels() {
    const res2 = await harness.models();
    if (!res2 || !res2.ok || !Array.isArray(res2.json?.models)) {
      throw Object.assign(new Error(res2?.stderr?.trim() || 'daftar model tidak tersedia dari River Pilot'), { statusCode: 502, kind: 'upstream' });
    }
    const list = res2.json.models;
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
    const tag = randomId(6);
    let counted = false;
    const done = () => {
      if (counted) {
        counted = false;
        inFlight -= 1;
      }
    };
    res.on('close', done);
    res.on('finish', done);
    try {
      const url = new URL(req.url, 'http://localhost');
      const pathname = url.pathname.replace(/\/+$/, '') || '/';

      // ---- Fase 0: validasi Host / Origin / CORS (K-1, M-10) ----
      if (!checkHost(req)) {
        return openaiError(res, 403, 'Host tidak diizinkan', 'invalid_request_error', 'forbidden_host');
      }
      const origin = req.headers.origin;
      const oc = originAllowed(origin);
      if (!oc.ok) {
        return openaiError(res, 403, 'Origin tidak diizinkan', 'invalid_request_error', 'forbidden_origin');
      }
      const corsHeaders = {};
      if (origin !== undefined) {
        corsHeaders['access-control-allow-origin'] = gateway.allowedOrigins.includes('*') ? '*' : oc.echo ?? String(origin);
        corsHeaders.vary = 'Origin';
      }

      if (req.method === 'OPTIONS') {
        res.writeHead(204, {
          ...corsHeaders,
          'access-control-allow-headers': 'authorization, content-type, x-rp-thread, x-conversation-id',
          'access-control-allow-methods': 'GET, POST, OPTIONS',
          'access-control-max-age': '600',
        });
        return res.end();
      }

      if (req.method === 'GET' && (pathname === '/health' || pathname === '/v1/health')) {
        // R-4: /health publik minimal; detail hanya bila terautentikasi.
        if (!authorized(req)) {
          return sendJson(res, 200, { status: 'ok', service: 'river-cli-api gateway' }, corsHeaders);
        }
        return sendJson(
          res,
          200,
          {
            status: 'ok',
            service: 'river-cli-api gateway',
            thread: gateway.thread,
            thread_mode: gateway.threadMode,
            auth: gateway.noAuth ? 'none' : 'bearer',
            endpoints: ['/v1/chat/completions', '/v1/responses', '/v1/completions', '/v1/models', '/v1/usage', '/v1/threads'],
          },
          corsHeaders,
        );
      }
      if (!pathname.startsWith('/v1/')) return openaiError(res, 404, `rute tidak dikenal: ${req.method} ${url.pathname}`);

      if (!authorized(req)) {
        res.setHeader('www-authenticate', 'Bearer realm="rp-gateway"');
        return openaiError(res, 401, 'kunci API salah atau tidak ada', 'authentication_error', 'invalid_api_key');
      }

      // ---- POST wajib JSON (tolak simple-request text/plain) ----
      if (req.method === 'POST') {
        const ct = String(req.headers['content-type'] ?? '').toLowerCase();
        if (!ct.startsWith('application/json')) {
          return openaiError(res, 415, 'content-type harus application/json', 'invalid_request_error', 'unsupported_media_type');
        }
      }

      // ---- Rate limit & batas konkurensi (M-8) ----
      const rl = rateLimit(req);
      if (!rl.ok) {
        res.setHeader('retry-after', String(rl.retryAfter));
        return openaiError(res, 429, 'terlalu banyak permintaan; coba lagi nanti', 'rate_limit_error', 'rate_limit_exceeded');
      }
      if (inFlight >= gateway.maxConcurrent) {
        res.setHeader('retry-after', '1');
        return openaiError(res, 429, 'server sibuk; coba lagi nanti', 'rate_limit_error', 'too_many_concurrent_requests');
      }
      inFlight += 1;
      counted = true;

      for (const [k, v] of Object.entries(corsHeaders)) res.setHeader(k, v);

      if (req.method === 'GET' && pathname === '/v1/models') {
        return sendJson(res, 200, { object: 'list', data: await listModels() }, corsHeaders);
      }
      if (req.method === 'GET' && pathname.startsWith('/v1/models/')) {
        let wanted;
        try {
          wanted = decodeURIComponent(pathname.slice('/v1/models/'.length));
        } catch {
          return openaiError(res, 400, 'encoding nama model tidak valid'); // R-5
        }
        const found = (await listModels()).find((m) => m.id === wanted);
        if (!found) return openaiError(res, 404, `model tidak ditemukan: ${wanted}`, 'invalid_request_error', 'model_not_found', 'model');
        return sendJson(res, 200, found, corsHeaders);
      }
      if (req.method === 'GET' && pathname === '/v1/usage') {
        return sendJson(res, 200, { object: 'usage.summary', ...usageLog.summary() }, corsHeaders);
      }
      if (req.method === 'GET' && pathname === '/v1/threads') {
        const list = await harness.threadList({});
        if (!list || !list.ok) {
          throw Object.assign(new Error(list?.stderr?.trim() || 'daftar thread tidak tersedia dari River Pilot'), { statusCode: 502, kind: 'upstream' });
        }
        return sendJson(res, 200, { object: 'list', data: Array.isArray(list.json) ? list.json : [], map: threadMap.snapshot() }, corsHeaders);
      }
      if (req.method === 'POST' && pathname === '/v1/chat/completions') return await handleChatCompletions(req, res);
      if (req.method === 'POST' && pathname === '/v1/responses') return await handleResponses(req, res);
      if (req.method === 'POST' && pathname === '/v1/completions') return await handleCompletions(req, res);
      return openaiError(res, 404, `rute tidak dikenal: ${req.method} ${url.pathname}`);
    } catch (e) {
      const status = e.statusCode ?? 500;
      const type = e.kind === 'upstream' ? 'upstream_error' : e.kind === 'timeout' ? 'timeout_error' : e.kind === 'invalid_request' ? 'invalid_request_error' : 'server_error';
      let message = e.message ?? 'kesalahan internal';
      if (e.kind === 'upstream') {
        // M-7: detail upstream hanya ke log internal; klien mendapat pesan umum + ref.
        logUpstreamError(e, tag);
        message = `River Pilot gagal memproses permintaan (ref ${tag})`;
      }
      const body = { error: { message, type, param: e.param ?? null, code: e.code ?? null }, x_river_pilot: { ...(e.rpInfo ?? {}), ref: tag } };
      if (!res.headersSent) {
        return sendJson(res, status, body);
      }
      try {
        res.write(`data: ${JSON.stringify({ error: body.error })}\n\n`);
        res.write('data: [DONE]\n\n');
        res.end();
      } catch {
        /* sudah ditutup */
      }
    }
  });

  server.usageLog = usageLog;
  server.threadMap = threadMap;
  server.gateway = gateway;
  server.errors = errors;
  server.threadState = threadState;
  return server;
}
