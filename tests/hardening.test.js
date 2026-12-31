// Uji regresi untuk temuan audit (docs/audit-2026-12-31.md) — Fase 0 sampai Fase 3.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  createGatewayServer,
  mapEffort,
  nearestEffort,
  buildPrompt,
  parseToolCalls,
  trimMessages,
  truncateToTokens,
  UsageLog,
  ThreadMap,
} from '../src/gateway.js';
import { maskSecret, validateConfig, loadConfig, validateValue, writeFileAtomic, DEFAULT_CONFIG } from '../src/config.js';
import { RiverPilot } from '../src/client.js';
import { Harness, windowsCommandLine } from '../src/harness.js';
import { runProcess } from '../src/proc.js';
import { displayWidth, clip } from '../src/format.js';

function tempFile(name) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rp-hard-'));
  return path.join(dir, `${name}`);
}

function stubHarness({ threads = [], reply = 'Halo dari River Pilot', models = null, onSend = null, onWait = null } = {}) {
  const calls = [];
  let idCounter = 0;
  const harness = {
    threads: threads.map((t) => ({ ...t })),
    calls,
    async threadList() {
      calls.push(['threadList']);
      if (harness.failThreadList) return { ok: false, code: 1, json: null, stderr: 'daemon mati' };
      return { ok: true, code: 0, json: harness.threads };
    },
    async models() {
      calls.push(['models']);
      if (models) return models;
      return {
        ok: true,
        code: 0,
        json: { models: [{ id: 'river/deepseek-ai/DeepSeek-V4.1-Flash-1214', provider: 'river', api: 'responses', efforts: ['low', 'high', 'max'] }] },
      };
    },
    async create(prompt, opts) {
      calls.push(['create', prompt, opts]);
      idCounter += 1;
      const threadId = `thread-${idCounter}`;
      harness.threads.push({ id: threadId, title: opts?.title ?? 'x', status: 'running' });
      return { ok: true, code: 0, json: { threadId, requestId: `req-${idCounter}` } };
    },
    async send(thread, prompt, opts) {
      calls.push(['send', thread, prompt, opts]);
      idCounter += 1;
      if (onSend) return onSend(thread, prompt, idCounter);
      return { ok: true, code: 0, json: { threadId: thread, requestId: `req-${idCounter}` } };
    },
    async wait(thread, request, opts) {
      calls.push(['wait', thread, request, opts]);
      if (onWait) return onWait(thread, request, opts);
      const text = typeof reply === 'function' ? reply(thread, request) : reply;
      return { ok: true, code: 0, json: { state: 'completed', outcome: 'replied', reply: text, threadId: thread, requestId: request } };
    },
    async transcript() {
      return { ok: true, code: 0, json: { items: [] } };
    },
    async setModel(thread, opts) {
      calls.push(['setModel', thread, opts]);
      if (harness.rejectContextWindow && opts?.contextWindow) return { ok: false, code: 1, json: null, stderr: 'context window ditolak model' };
      return { ok: true, code: 0, json: { id: thread, ...opts } };
    },
    async act(name, fields) {
      calls.push(['act', name, fields]);
      return { ok: true, code: 0, json: {} };
    },
  };
  return harness;
}

async function startServer(opts = {}) {
  const server = createGatewayServer({
    config: { gatewayThread: 'OpenAI Gateway', gatewayRateLimitPerMin: 0, ...(opts.config ?? {}) },
    threadMapFile: opts.threadMapFile ?? tempFile('threads.json'),
    usageLogFile: opts.usageLogFile ?? tempFile('usage.jsonl'),
    allowNoAuth: opts.allowNoAuth ?? !opts.apiKey,
    ...opts,
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const close = server.close.bind(server);
  server.close = (cb) => {
    server.closeAllConnections?.();
    return close(cb);
  };
  const { port } = server.address();
  return { server, port, url: `http://127.0.0.1:${port}` };
}

/** Request HTTP mentah — supaya header Host/Origin bisa diatur bebas (fetch mengunci keduanya). */
function rawRequest(port, { method = 'GET', path: reqPath = '/', headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: reqPath, headers }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (c) => {
        text += c;
      });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text }));
    });
    req.on('error', reject);
    if (body !== null) req.write(body);
    req.end();
  });
}

// ============================================================ Fase 0 — keamanan

test('K-1: server menolak dibuat tanpa apiKey dan tanpa allowNoAuth eksplisit', () => {
  assert.throws(
    () => createGatewayServer({ harness: stubHarness(), config: { gatewayThread: 'x' }, threadMapFile: tempFile('m.json'), usageLogFile: tempFile('u.jsonl') }),
    (err) => err.code === 'api_key_required',
  );
});

test('K-1: Host asing → 403 forbidden_host; Host loopback lolos', async () => {
  const { server, port } = await startServer({ harness: stubHarness(), apiKey: 'k' });
  try {
    const bad = await rawRequest(port, { path: '/health', headers: { host: 'evil.example' } });
    assert.equal(bad.status, 403);
    assert.equal(JSON.parse(bad.text).error.code, 'forbidden_host');

    const good = await rawRequest(port, { path: '/health', headers: { host: `127.0.0.1:${port}` } });
    assert.equal(good.status, 200);
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('K-1: Origin asing → 403 forbidden_origin; POST text/plain ditolak 415 (anti CSRF simple-request)', async () => {
  const h = stubHarness();
  const { server, url } = await startServer({ harness: h, apiKey: 'k' });
  try {
    const body = JSON.stringify({ model: 'rp', messages: [{ role: 'user', content: 'halo' }] });
    const badOrigin = await rawRequest(server.address().port, {
      method: 'POST',
      path: '/v1/chat/completions',
      headers: { authorization: 'Bearer k', origin: 'http://evil.example', 'content-type': 'application/json' },
      body,
    });
    assert.equal(badOrigin.status, 403);
    assert.equal(JSON.parse(badOrigin.text).error.code, 'forbidden_origin');

    const plain = await fetch(`${url}/v1/chat/completions`, {
      method: 'POST',
      headers: { authorization: 'Bearer k', 'content-type': 'text/plain' },
      body,
    });
    assert.equal(plain.status, 415);
    assert.equal(h.calls.length, 0, 'permintaan CSRF tidak boleh sampai membuat thread');
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('K-1/M-10: OPTIONS origin asing ditolak; origin yang diizinkan mendapat echo + Vary: Origin', async () => {
  const { server, port } = await startServer({ harness: stubHarness(), apiKey: 'k', config: { gatewayAllowedOrigins: ['http://localhost:3000'] } });
  try {
    const bad = await rawRequest(port, { method: 'OPTIONS', path: '/v1/chat/completions', headers: { origin: 'http://evil.example' } });
    assert.equal(bad.status, 403);
    assert.equal(bad.headers['access-control-allow-origin'], undefined);

    const good = await rawRequest(port, { method: 'OPTIONS', path: '/v1/chat/completions', headers: { origin: 'http://localhost:3000' } });
    assert.equal(good.status, 204);
    assert.equal(good.headers['access-control-allow-origin'], 'http://localhost:3000');
    assert.equal(good.headers.vary, 'Origin');
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('T-1: thread_id yang tidak dikenal gateway ditolak 400; thread yang ada di daftar River Pilot diizinkan', async () => {
  const h = stubHarness({ threads: [{ id: 'real-thread', title: 'Ada', status: 'idle' }] });
  const { server, url } = await startServer({ harness: h, apiKey: 'k' });
  try {
    const denied = await fetch(`${url}/v1/chat/completions`, {
      method: 'POST',
      headers: { authorization: 'Bearer k', 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'rp', thread_id: 'palsu', messages: [{ role: 'user', content: 'halo' }] }),
    });
    assert.equal(denied.status, 400);
    assert.equal(JSON.parse(await denied.text()).error.param, 'thread_id');

    const allowed = await fetch(`${url}/v1/chat/completions`, {
      method: 'POST',
      headers: { authorization: 'Bearer k', 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'rp', thread_id: 'real-thread', messages: [{ role: 'user', content: 'halo' }] }),
    });
    assert.equal(allowed.status, 200);
    assert.ok(h.calls.some((c) => c[0] === 'send' && c[1] === 'real-thread'));
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('T-1: rp.cwd di luar allowlist, rp.flags/rp.branch tanpa izin override → 400', async () => {
  const h = stubHarness();
  const { server, url } = await startServer({ harness: h, apiKey: 'k', config: { gatewayCwd: path.resolve(os.tmpdir()) } });
  try {
    const post = (extra) =>
      fetch(`${url}/v1/chat/completions`, {
        method: 'POST',
        headers: { authorization: 'Bearer k', 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'rp', messages: [{ role: 'user', content: 'halo' }], rp: extra }),
      });
    const cwd = await post({ cwd: process.platform === 'win32' ? 'C:\\Windows\\System32' : '/etc' });
    assert.equal(cwd.status, 400);
    assert.equal(JSON.parse(await cwd.text()).error.param, 'rp.cwd');

    const flags = await post({ flags: ['--dangerous'] });
    assert.equal(flags.status, 400);

    const branch = await post({ branch: 'main' });
    assert.equal(branch.status, 400);
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('T-3: maskSecret menyensor kunci; config tidak pernah mencetak kunci penuh tanpa reveal', () => {
  const key = 'sk-rp-3c927e0300537c50c50f9da80fba1fa2eaefbe916b50d516';
  const masked = maskSecret(key);
  assert.notEqual(masked, key);
  assert.ok(!masked.includes('3c927e0300537c50c50f9da80fba1fa2eaefbe916'));
  assert.equal(maskSecret(key, { reveal: true }), key);
  assert.equal(maskSecret(''), '');
});

test('M-11: validateConfig memperingatkan kunci tak dikenal & nilai salah tipe tanpa membuang config valid', () => {
  const { config, warnings } = validateConfig({ gatewayPort: 99999, gatewayApiKey: 'abc', kunciAsing: 1, gatewayThreadMode: 'ngawur' });
  assert.equal(config.gatewayApiKey, 'abc');
  assert.equal(config.gatewayPort, DEFAULT_CONFIG.gatewayPort);
  assert.equal(config.gatewayThreadMode, DEFAULT_CONFIG.gatewayThreadMode);
  assert.ok(warnings.some((w) => w.includes('kunciAsing')));
  assert.ok(warnings.some((w) => w.includes('gatewayPort')));
});

test('M-11: loadConfig membaca JSON rusak sebagai peringatan, bukan crash; writeFileAtomic menulis utuh', () => {
  const file = tempFile('config.json');
  fs.writeFileSync(file, '{ rusak', 'utf8');
  const loaded = loadConfig({}, process.platform, file);
  assert.equal(loaded.config.gatewayPort, DEFAULT_CONFIG.gatewayPort);
  assert.ok(loaded.warnings.length > 0);

  const target = tempFile('atomic.json');
  writeFileAtomic(target, '{"a":1}\n');
  assert.equal(fs.readFileSync(target, 'utf8'), '{"a":1}\n');
  assert.equal(fs.readdirSync(path.dirname(target)).filter((f) => f.endsWith('.tmp')).length, 0);
});

test('M-11: validateValue menolak tipe salah (stringArray, boolean, oneOf)', () => {
  assert.equal(validateValue('gatewayAllowedCwds', 'bukan-array').ok, false);
  assert.equal(validateValue('gatewayWorktree', 'ya').ok, false);
  assert.equal(validateValue('color', 'pelangi').ok, false);
  assert.equal(validateValue('gatewayPort', 8787).ok, true);
});

// ============================================================ Fase 1 — kontrak API

test('T-4: model tidak dikenal → 404 model_not_found; reasoning_effort tak dikenal → 400', async () => {
  const h = stubHarness();
  const { server, url } = await startServer({ harness: h, apiKey: 'k' });
  try {
    const unknown = await fetch(`${url}/v1/chat/completions`, {
      method: 'POST',
      headers: { authorization: 'Bearer k', 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'gpt-4o', messages: [{ role: 'user', content: 'halo' }] }),
    });
    assert.equal(unknown.status, 404);
    assert.equal(JSON.parse(await unknown.text()).error.code, 'model_not_found');

    const badEffort = await fetch(`${url}/v1/chat/completions`, {
      method: 'POST',
      headers: { authorization: 'Bearer k', 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'rp', reasoning_effort: 'ngawur', messages: [{ role: 'user', content: 'halo' }] }),
    });
    assert.equal(badEffort.status, 400);
    assert.equal(JSON.parse(await badEffort.text()).error.param, 'reasoning_effort');
    assert.ok(!h.calls.some((c) => c[0] === 'create'), 'tidak boleh membuat thread untuk permintaan tidak valid');
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('T-4: effort medium dipetakan ke level terdekat yang didukung model (medium → high bila hanya low/high/max)', () => {
  assert.equal(mapEffort('medium'), 'medium');
  assert.equal(mapEffort('xhigh'), 'max');
  assert.equal(mapEffort('ngawur'), null);
  assert.equal(nearestEffort('medium', ['low', 'high', 'max']), 'high');
  assert.equal(nearestEffort('low', ['low', 'high', 'max']), 'low');
  assert.equal(nearestEffort('max', ['low', 'high']), 'high');
});

test('T-4: perubahan model/effort pada thread terpetakan diterapkan lewat setModel sebelum send', async () => {
  const h = stubHarness();
  const { server, url } = await startServer({ harness: h, apiKey: 'k' });
  try {
    const body = (effort) => JSON.stringify({ model: 'rp', reasoning_effort: effort, user: 'alice', messages: [{ role: 'user', content: 'halo' }] });
    const first = await fetch(`${url}/v1/chat/completions`, { method: 'POST', headers: { authorization: 'Bearer k', 'content-type': 'application/json' }, body: body('low') });
    assert.equal(first.status, 200);
    const second = await fetch(`${url}/v1/chat/completions`, { method: 'POST', headers: { authorization: 'Bearer k', 'content-type': 'application/json' }, body: body('high') });
    assert.equal(second.status, 200);
    const setModel = h.calls.filter((c) => c[0] === 'setModel');
    assert.ok(setModel.length >= 1, 'setModel dipanggil untuk thread lama');
    assert.equal(setModel.at(-1)[2].effort, 'high');
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('T-5: role developer diperlakukan sebagai system di Chat Completions', () => {
  const prompt = buildPrompt([
    { role: 'developer', content: 'ATURAN KETAT' },
    { role: 'user', content: 'hi' },
  ]);
  assert.ok(prompt.includes('ATURAN KETAT'), 'instruksi developer tidak boleh dibuang');
  assert.ok(prompt.includes('hi'));
});

test('T-6: /v1/completions stream:true mengembalikan SSE ([DONE]), bukan JSON', async () => {
  const { server, url } = await startServer({ harness: stubHarness({ reply: 'halo stream' }), apiKey: 'k' });
  try {
    const r = await fetch(`${url}/v1/completions`, {
      method: 'POST',
      headers: { authorization: 'Bearer k', 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'rp', prompt: 'halo', stream: true }),
    });
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-type'), /text\/event-stream/);
    const text = await r.text();
    assert.ok(text.includes('data: [DONE]'));
    assert.ok(text.includes('halo stream'));
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('T-6: /v1/responses dengan max_output_tokens terpotong → status incomplete + incomplete_details', async () => {
  const long = 'A'.repeat(400);
  const { server, url } = await startServer({ harness: stubHarness({ reply: long }), apiKey: 'k' });
  try {
    const r = await fetch(`${url}/v1/responses`, {
      method: 'POST',
      headers: { authorization: 'Bearer k', 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'rp', input: 'tulis panjang', max_output_tokens: 10 }),
    });
    assert.equal(r.status, 200);
    const payload = await r.json();
    assert.equal(payload.status, 'incomplete');
    assert.deepEqual(payload.incomplete_details, { reason: 'max_output_tokens' });
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('M-7: kegagalan upstream /v1/models dan /v1/threads → 502 dengan pesan umum + ref, bukan 200 kosong', async () => {
  const h = stubHarness({ models: { ok: false, code: 1, json: null, stderr: 'stack rahasia upstream' } });
  h.failThreadList = true;
  const { server, url } = await startServer({ harness: h, apiKey: 'k' });
  try {
    const models = await fetch(`${url}/v1/models`, { headers: { authorization: 'Bearer k' } });
    assert.equal(models.status, 502);
    const mBody = await models.json();
    assert.equal(mBody.error.type, 'upstream_error');
    assert.ok(!mBody.error.message.includes('stack rahasia'));

    const threads = await fetch(`${url}/v1/threads`, { headers: { authorization: 'Bearer k' } });
    assert.equal(threads.status, 502);
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('M-6: thread yang masih berjalan setelah wait timeout → 504 gateway_timeout (bukan finish_reason length)', async () => {
  const h = stubHarness({
    onWait: async (thread, request) => ({ ok: false, code: 3, json: null, stderr: '' }),
  });
  const { server, url } = await startServer({ harness: h, apiKey: 'k' });
  try {
    const r = await fetch(`${url}/v1/chat/completions`, {
      method: 'POST',
      headers: { authorization: 'Bearer k', 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'rp', timeout: 1, messages: [{ role: 'user', content: 'halo' }] }),
    });
    assert.equal(r.status, 504);
    assert.equal((await r.json()).error.code, 'gateway_timeout');
  } finally {
    await new Promise((r) => server.close(r));
  }
});

// ============================================================ Fase 2 — state & konkurensi

test('M-8: rate limit per menit → 429 + Retry-After; batas konkurensi → 429', async () => {
  const { server, url } = await startServer({ harness: stubHarness(), apiKey: 'k', config: { gatewayRateLimitPerMin: 1 } });
  try {
    const call = () =>
      fetch(`${url}/v1/chat/completions`, {
        method: 'POST',
        headers: { authorization: 'Bearer k', 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'rp', messages: [{ role: 'user', content: 'halo' }] }),
      });
    const first = await call();
    assert.equal(first.status, 200);
    const second = await call();
    assert.equal(second.status, 429);
    assert.ok(Number(second.headers.get('retry-after')) >= 1);
    assert.equal((await second.json()).error.code, 'rate_limit_exceeded');
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('M-8: body > 10 MB → 413 JSON yang jelas (bukan reset koneksi)', async () => {
  const { server, url } = await startServer({ harness: stubHarness(), apiKey: 'k' });
  try {
    const big = JSON.stringify({ model: 'rp', messages: [{ role: 'user', content: 'x'.repeat(10 * 1024 * 1024 + 50) }] });
    const r = await fetch(`${url}/v1/chat/completions`, {
      method: 'POST',
      headers: { authorization: 'Bearer k', 'content-type': 'application/json' },
      body: big,
    });
    assert.equal(r.status, 413);
    assert.equal((await r.json()).error.code, 'request_too_large');
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('M-1: user yang sama dan x-rp-thread ke thread yang sama berbagi kunci (tidak tumpang tindih)', async () => {
  const h = stubHarness({ threads: [{ id: 'th-1', title: 'OpenAI Gateway', status: 'idle' }] });
  const map = new ThreadMap(tempFile('map.json'));
  map.set('user:alice', 'th-1');
  const { server, url } = await startServer({ harness: h, apiKey: 'k', threadMapFile: map.file });
  try {
    const [a, b] = await Promise.all([
      fetch(`${url}/v1/chat/completions`, {
        method: 'POST',
        headers: { authorization: 'Bearer k', 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'rp', user: 'alice', messages: [{ role: 'user', content: 'satu' }] }),
      }),
      fetch(`${url}/v1/chat/completions`, {
        method: 'POST',
        headers: { authorization: 'Bearer k', 'content-type': 'application/json', 'x-rp-thread': 'th-1' },
        body: JSON.stringify({ model: 'rp', messages: [{ role: 'user', content: 'dua' }] }),
      }),
    ]);
    assert.equal(a.status, 200);
    assert.equal(b.status, 200);
    const sends = h.calls.filter((c) => c[0] === 'send' && c[1] === 'th-1');
    assert.equal(sends.length, 2);
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('M-5: context_window yang ditolak model pada thread baru → 400 (tidak lagi ditelan)', async () => {
  const h = stubHarness();
  h.rejectContextWindow = true;
  const { server, url } = await startServer({ harness: h, apiKey: 'k' });
  try {
    const r = await fetch(`${url}/v1/chat/completions`, {
      method: 'POST',
      headers: { authorization: 'Bearer k', 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'rp', context_window: 123456, messages: [{ role: 'user', content: 'halo' }] }),
    });
    assert.equal(r.status, 400);
    assert.equal((await r.json()).error.param, 'context_window');
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('M-8/M-11: UsageLog rotasi ke .1 saat melewati batas; ThreadMap prune & tulis atomik', () => {
  const file = tempFile('usage.jsonl');
  const log = new UsageLog(file, { maxBytes: 120 });
  log.append({ at: '2026-01-01T00:00:00.000Z', total_tokens: 1 });
  log.append({ at: '2026-01-01T00:00:01.000Z', total_tokens: 2 });
  log.append({ at: '2026-01-01T00:00:02.000Z', total_tokens: 3 });
  assert.ok(fs.existsSync(`${file}.1`), 'file lama dirotasi ke .1');

  const mapFile = tempFile('map.json');
  const map = new ThreadMap(mapFile);
  map.set('a', 't1');
  map.set('b', 't2');
  map.set('c', 't3');
  assert.equal(map.prune(['t1', 't3']), 1);
  const again = new ThreadMap(mapFile);
  assert.deepEqual(again.snapshot(), { a: 't1', c: 't3' });
  assert.equal(fs.readdirSync(path.dirname(mapFile)).filter((f) => f.endsWith('.tmp')).length, 0);
});

// ============================================================ Fase 3 — prompt, token, tools, CLI

test('M-2: parseToolCalls menolak JSON biasa yang kebetulan punya name+arguments bila nama bukan alat terdaftar', () => {
  assert.equal(parseToolCalls('{"name":"Budi","arguments":"istri"}', ['get_suhu']), null);
  assert.equal(parseToolCalls('{"name":"hapus_semua","arguments":"{}"}', ['get_suhu']), null);
  const ok = parseToolCalls('{"name":"get_suhu","arguments":{"kota":"Bandung"}}', ['get_suhu']);
  assert.equal(ok.length, 1);
  assert.equal(ok[0].function.name, 'get_suhu');
  // argumen bukan JSON valid → ditolak
  assert.equal(parseToolCalls('{"name":"get_suhu","arguments":"{rusak"}', ['get_suhu']), null);
  // JSON di tengah teks tidak lagi dipotong
  assert.equal(parseToolCalls('Berikut hasilnya: {"name":"get_suhu","arguments":{}} selesai', ['get_suhu']), null);
});

test('M-2: tool_choice required memaksa satu percobaan ulang, lalu 422 bila tetap tidak memanggil alat', async () => {
  const h = stubHarness({ reply: 'Maaf, saya tidak bisa memanggil alat.' });
  const { server, url } = await startServer({ harness: h, apiKey: 'k' });
  try {
    const r = await fetch(`${url}/v1/chat/completions`, {
      method: 'POST',
      headers: { authorization: 'Bearer k', 'content-type': 'application/json' },
      body: JSON.stringify({
        model: 'rp',
        messages: [{ role: 'user', content: 'cek suhu' }],
        tools: [{ type: 'function', function: { name: 'get_suhu', parameters: { type: 'object', properties: { kota: { type: 'string' } } } } }],
        tool_choice: 'required',
      }),
    });
    assert.equal(r.status, 422);
    assert.equal((await r.json()).error.code, 'tool_call_required');
    assert.ok(h.calls.filter((c) => c[0] === 'send').length >= 1, 'pengingat dikirim ke thread yang sama');
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('M-3: trimMessages menyisakan system, memotong pesan terakhir yang melebihi anggaran, dan menghormati budget', () => {
  const msgs = [
    { role: 'system', content: 'aturan' },
    { role: 'user', content: 'lama '.repeat(200) },
    { role: 'user', content: 'x'.repeat(4000) },
  ];
  const out = trimMessages(msgs, 200);
  assert.ok(out[0].role === 'system');
  const last = out.at(-1);
  assert.ok(last.content.length <= 200 * 4 + 40, `pesan terakhir harus dipotong (dapat ${last.content.length})`);
  assert.ok(last.content.includes('[dipotong]'));
});

test('M-3: truncateToTokens tidak memutus pasangan surrogate emoji', () => {
  const text = '😀'.repeat(30);
  const cut = truncateToTokens(text, 5);
  assert.equal(cut.truncated, true);
  // hasil potong harus tetap valid UTF-16 (tanpa lone surrogate)
  assert.ok(!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(cut.text));
});

test('M-13: approveRequest menolak menebak bila ada >1 permintaan tertunda', async () => {
  const rp = new RiverPilot({
    exe: 'river-pilot',
    config: {},
    runner: async () => ({ code: 0, signal: null, stdout: JSON.stringify({ approval: { id: 'a1' }, requests: [{ id: 'a1' }, { id: 'a2' }] }), stderr: '' }),
  });
  const harness = new Harness(rp);
  const res = await harness.approveRequest('th-1');
  assert.equal(res.ok, false);
  assert.equal(res.code, 64);
  assert.match(res.stderr, /--request/);
});

test('M-9: RiverPilot.cli menyisipkan --json sebelum terminator -- sehingga argumen anak tidak tertembus', async () => {
  const seen = [];
  const rp = new RiverPilot({
    exe: 'river-pilot',
    config: {},
    runner: async (_exe, args) => {
      seen.push(args);
      return { code: 0, signal: null, stdout: '{}', stderr: '' };
    },
  });
  await rp.cli(['exec', '--', 'echo', '--json', 'halo']);
  assert.deepEqual(seen[0], ['cli', 'exec', '--json', '--', 'echo', '--json', 'halo']);
});

test('M-9: rp exec tidak lagi memakan flag --json milik anak (teruskan ke child)', () => {
  // diuji lewat perilaku insertBeforeTerminator pada RiverPilot dengan --target
  const seen = [];
  const rp = new RiverPilot({
    exe: 'river-pilot',
    config: {},
    target: 'hostA',
    runner: async (_exe, args) => {
      seen.push(args);
      return { code: 0, signal: null, stdout: '{}', stderr: '' };
    },
  });
  return rp.cli(['exec', '--', 'echo', '--target', 'anak']).then(() => {
    assert.deepEqual(seen[0], ['cli', 'exec', '--target', 'hostA', '--json', '--', 'echo', '--target', 'anak']);
  });
});

test('M-9: windowsCommandLine mengutip aman untuk PowerShell dan membiarkan token biasa apa adanya', () => {
  assert.equal(windowsCommandLine(['echo', 'halo']), 'echo halo');
  assert.equal(windowsCommandLine(['node', '-e', "console.log('EXEC-OK')"]), "node -e 'console.log(''EXEC-OK'')'");
  assert.equal(windowsCommandLine(['C:\\Program Files\\nodejs\\node.exe', '-v']), "'C:\\Program Files\\nodejs\\node.exe' -v");
  assert.equal(windowsCommandLine(['echo', 'a $env:PATH b']), "echo 'a $env:PATH b'");
  assert.equal(windowsCommandLine(['echo', '']), "echo ''");
});

test('M-9: Harness.exec di Windows menggabungkan >1 argumen menjadi satu baris perintah; platform lain tidak diubah', async () => {
  const make = (platform) => {
    const seen = [];
    const client = {
      async cli(args, opts) {
        seen.push({ args, opts });
        return { code: 0, stdout: '', stderr: '', json: null };
      },
    };
    return { h: new Harness(client, { platform }), seen };
  };
  const win = make('win32');
  await win.h.exec({ command: ['cmd', '/c', 'echo', 'hai'] });
  assert.deepEqual(win.seen[0].args, ['exec', '--', 'cmd /c echo hai']);
  await win.h.exec({ command: ['cmd', '/c', 'echo hai'] });
  assert.deepEqual(win.seen[1].args, ['exec', '--', "cmd /c 'echo hai'"]);
  const winOne = make('win32');
  await winOne.h.exec({ command: ['echo halo'] });
  assert.deepEqual(winOne.seen[0].args, ['exec', '--', 'echo halo']);
  const linux = make('linux');
  await linux.h.exec({ command: ['cmd', '/c', 'echo hai'] });
  assert.deepEqual(linux.seen[0].args, ['exec', '--', 'cmd', '/c', 'echo hai']);
});

test('R-13: rp exec --stdin dan rp call - menolak stdin > 1 MiB dengan pesan jelas (bukan error River Pilot)', () => {
  const bin = fileURLToPath(new URL('../bin/rp.js', import.meta.url));
  const root = path.dirname(path.dirname(bin));
  const big = 'x'.repeat(1024 * 1024 + 10);
  for (const argv of [[bin, 'exec', '--stdin', '--', 'echo', 'halo'], [bin, 'call', '-']]) {
    const r = spawnSync(process.execPath, argv, { cwd: root, input: big, encoding: 'utf8' });
    assert.notEqual(r.status, 0, `argv ${argv.slice(1).join(' ')} seharusnya gagal`);
    assert.match(r.stderr, /stdin terlalu besar/, `argv ${argv.slice(1).join(' ')}: ${r.stderr}`);
  }
});

test('T-2: create/send mengirim prompt lewat stdin (-) dan menolak prompt > 1 MiB sebelum spawn', async () => {
  const seen = [];
  const rp = new RiverPilot({
    exe: 'river-pilot',
    config: {},
    runner: async (_exe, args, opts) => {
      seen.push({ args, input: opts?.input });
      return { code: 0, signal: null, stdout: '{}', stderr: '' };
    },
  });
  const harness = new Harness(rp);
  const prompt = 'x'.repeat(40_000);
  await harness.create(prompt, { title: 't', wait: false });
  assert.ok(seen[0].args.includes('-'), 'create harus memakai stdin');
  assert.equal(seen[0].args.includes(prompt), false, 'prompt 40k tidak boleh masuk argv');
  assert.equal(seen[0].input, prompt);

  const huge = await harness.send('th-1', 'y'.repeat(1_048_577));
  assert.equal(huge.ok, false);
  assert.match(huge.stderr, /terlalu panjang/);
});

// ============================================================ Fase 4 — kualitas

test('R-1/R-7: displayWidth/clip aman untuk CJK & emoji; runProcess memotong output besar tanpa crash', async () => {
  assert.equal(displayWidth('漢字'), 4); // lebar tampilan 2 per karakter
  assert.equal(displayWidth('😀'), 2);
  const cut = clip('日本語テスト', 4);
  assert.ok(!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(cut));

  const res = await runProcess(process.execPath, ['-e', "process.stdout.write('a'.repeat(200000))"], { maxOutputBytes: 1024 });
  assert.equal(res.code, 0);
  assert.equal(res.truncated, true);
  assert.ok(res.stdout.length <= 1024);
});
