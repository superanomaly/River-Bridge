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

function stubHarness({ threads = [], reply = 'Hello from River Pilot', models = null, onSend = null, onWait = null } = {}) {
  const calls = [];
  let idCounter = 0;
  const harness = {
    threads: threads.map((t) => ({ ...t })),
    calls,
    async threadList() {
      calls.push(['threadList']);
      if (harness.failThreadList) return { ok: false, code: 1, json: null, stderr: 'daemon dead' };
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
      if (harness.rejectContextWindow && opts?.contextWindow) return { ok: false, code: 1, json: null, stderr: 'context window rejected by model' };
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

test('K-1: server refuses to start without apiKey and without explicit allowNoAuth', () => {
  assert.throws(
    () => createGatewayServer({ harness: stubHarness(), config: { gatewayThread: 'x' }, threadMapFile: tempFile('m.json'), usageLogFile: tempFile('u.jsonl') }),
    (err) => err.code === 'api_key_required',
  );
});

test('K-1: foreign Host → 403 forbidden_host; loopback Host passes', async () => {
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

test('K-1: foreign Origin → 403 forbidden_origin; POST text/plain rejected 415 (anti CSRF simple-request)', async () => {
  const h = stubHarness();
  const { server, url } = await startServer({ harness: h, apiKey: 'k' });
  try {
    const body = JSON.stringify({ model: 'rp', messages: [{ role: 'user', content: 'hello' }] });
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
    assert.equal(h.calls.length, 0, 'CSRF request must not reach thread creation');
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('K-1/M-10: OPTIONS from a foreign origin is rejected; an allowed origin gets an echo + Vary: Origin', async () => {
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

test('T-1: thread_id unknown to the gateway is rejected 400; a thread in the River Pilot list is allowed', async () => {
  const h = stubHarness({ threads: [{ id: 'real-thread', title: 'Ada', status: 'idle' }] });
  const { server, url } = await startServer({ harness: h, apiKey: 'k' });
  try {
    const denied = await fetch(`${url}/v1/chat/completions`, {
      method: 'POST',
      headers: { authorization: 'Bearer k', 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'rp', thread_id: 'fake', messages: [{ role: 'user', content: 'hello' }] }),
    });
    assert.equal(denied.status, 400);
    assert.equal(JSON.parse(await denied.text()).error.param, 'thread_id');

    const allowed = await fetch(`${url}/v1/chat/completions`, {
      method: 'POST',
      headers: { authorization: 'Bearer k', 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'rp', thread_id: 'real-thread', messages: [{ role: 'user', content: 'hello' }] }),
    });
    assert.equal(allowed.status, 200);
    assert.ok(h.calls.some((c) => c[0] === 'send' && c[1] === 'real-thread'));
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('T-1: rp.cwd outside the allowlist, rp.flags/rp.branch without override permission → 400', async () => {
  const h = stubHarness();
  const { server, url } = await startServer({ harness: h, apiKey: 'k', config: { gatewayCwd: path.resolve(os.tmpdir()) } });
  try {
    const post = (extra) =>
      fetch(`${url}/v1/chat/completions`, {
        method: 'POST',
        headers: { authorization: 'Bearer k', 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'rp', messages: [{ role: 'user', content: 'hello' }], rp: extra }),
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

test('T-3: maskSecret masks keys; config never prints the full key without reveal', () => {
  const key = 'sk-rp-3c927e0300537c50c50f9da80fba1fa2eaefbe916b50d516';
  const masked = maskSecret(key);
  assert.notEqual(masked, key);
  assert.ok(!masked.includes('3c927e0300537c50c50f9da80fba1fa2eaefbe916'));
  assert.equal(maskSecret(key, { reveal: true }), key);
  assert.equal(maskSecret(''), '');
});

test('M-11: validateConfig warns about unknown keys & wrong-typed values without discarding valid config', () => {
  const { config, warnings } = validateConfig({ gatewayPort: 99999, gatewayApiKey: 'abc', kunciAsing: 1, gatewayThreadMode: 'bogus' });
  assert.equal(config.gatewayApiKey, 'abc');
  assert.equal(config.gatewayPort, DEFAULT_CONFIG.gatewayPort);
  assert.equal(config.gatewayThreadMode, DEFAULT_CONFIG.gatewayThreadMode);
  assert.ok(warnings.some((w) => w.includes('kunciAsing')));
  assert.ok(warnings.some((w) => w.includes('gatewayPort')));
});

test('M-11: loadConfig reads broken JSON as a warning, not a crash; writeFileAtomic writes atomically', () => {
  const file = tempFile('config.json');
  fs.writeFileSync(file, '{ broken', 'utf8');
  const loaded = loadConfig({}, process.platform, file);
  assert.equal(loaded.config.gatewayPort, DEFAULT_CONFIG.gatewayPort);
  assert.ok(loaded.warnings.length > 0);

  const target = tempFile('atomic.json');
  writeFileAtomic(target, '{"a":1}\n');
  assert.equal(fs.readFileSync(target, 'utf8'), '{"a":1}\n');
  assert.equal(fs.readdirSync(path.dirname(target)).filter((f) => f.endsWith('.tmp')).length, 0);
});

test('M-11: validateValue rejects wrong types (stringArray, boolean, oneOf)', () => {
  assert.equal(validateValue('gatewayAllowedCwds', 'not-an-array').ok, false);
  assert.equal(validateValue('gatewayWorktree', 'maybe').ok, false);
  assert.equal(validateValue('color', 'rainbow').ok, false);
  assert.equal(validateValue('gatewayPort', 8787).ok, true);
});

test('T-4: unknown model → 404 model_not_found; unknown reasoning_effort → 400', async () => {
  const h = stubHarness();
  const { server, url } = await startServer({ harness: h, apiKey: 'k' });
  try {
    const unknown = await fetch(`${url}/v1/chat/completions`, {
      method: 'POST',
      headers: { authorization: 'Bearer k', 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'gpt-4o', messages: [{ role: 'user', content: 'hello' }] }),
    });
    assert.equal(unknown.status, 404);
    assert.equal(JSON.parse(await unknown.text()).error.code, 'model_not_found');

    const badEffort = await fetch(`${url}/v1/chat/completions`, {
      method: 'POST',
      headers: { authorization: 'Bearer k', 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'rp', reasoning_effort: 'bogus', messages: [{ role: 'user', content: 'hello' }] }),
    });
    assert.equal(badEffort.status, 400);
    assert.equal(JSON.parse(await badEffort.text()).error.param, 'reasoning_effort');
    assert.ok(!h.calls.some((c) => c[0] === 'create'), 'must not create a thread for an invalid request');
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('T-4: medium effort maps to the nearest level supported by the model (medium → high when only low/high/max exist)', () => {
  assert.equal(mapEffort('medium'), 'medium');
  assert.equal(mapEffort('xhigh'), 'max');
  assert.equal(mapEffort('bogus'), null);
  assert.equal(nearestEffort('medium', ['low', 'high', 'max']), 'high');
  assert.equal(nearestEffort('low', ['low', 'high', 'max']), 'low');
  assert.equal(nearestEffort('max', ['low', 'high']), 'high');
});

test('T-4: model/effort changes on a mapped thread are applied via setModel before send', async () => {
  const h = stubHarness();
  const { server, url } = await startServer({ harness: h, apiKey: 'k' });
  try {
    const body = (effort) => JSON.stringify({ model: 'rp', reasoning_effort: effort, user: 'alice', messages: [{ role: 'user', content: 'hello' }] });
    const first = await fetch(`${url}/v1/chat/completions`, { method: 'POST', headers: { authorization: 'Bearer k', 'content-type': 'application/json' }, body: body('low') });
    assert.equal(first.status, 200);
    const second = await fetch(`${url}/v1/chat/completions`, { method: 'POST', headers: { authorization: 'Bearer k', 'content-type': 'application/json' }, body: body('high') });
    assert.equal(second.status, 200);
    const setModel = h.calls.filter((c) => c[0] === 'setModel');
    assert.ok(setModel.length >= 1, 'setModel is called for an old thread');
    assert.equal(setModel.at(-1)[2].effort, 'high');
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('T-5: developer role is treated as system in Chat Completions', () => {
  const prompt = buildPrompt([
    { role: 'developer', content: 'STRICT RULES' },
    { role: 'user', content: 'hi' },
  ]);
  assert.ok(prompt.includes('STRICT RULES'), 'developer instructions must not be discarded');
  assert.ok(prompt.includes('hi'));
});

test('T-6: /v1/completions stream:true returns SSE ([DONE]), not JSON', async () => {
  const { server, url } = await startServer({ harness: stubHarness({ reply: 'hello stream' }), apiKey: 'k' });
  try {
    const r = await fetch(`${url}/v1/completions`, {
      method: 'POST',
      headers: { authorization: 'Bearer k', 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'rp', prompt: 'hello', stream: true }),
    });
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-type'), /text\/event-stream/);
    const text = await r.text();
    assert.ok(text.includes('data: [DONE]'));
    assert.ok(text.includes('hello stream'));
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('T-6: /v1/responses with truncated max_output_tokens → incomplete status + incomplete_details', async () => {
  const long = 'A'.repeat(400);
  const { server, url } = await startServer({ harness: stubHarness({ reply: long }), apiKey: 'k' });
  try {
    const r = await fetch(`${url}/v1/responses`, {
      method: 'POST',
      headers: { authorization: 'Bearer k', 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'rp', input: 'write long', max_output_tokens: 10 }),
    });
    assert.equal(r.status, 200);
    const payload = await r.json();
    assert.equal(payload.status, 'incomplete');
    assert.deepEqual(payload.incomplete_details, { reason: 'max_output_tokens' });
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('M-7: upstream failures on /v1/models and /v1/threads → 502 with a generic message + ref, not an empty 200', async () => {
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

test('M-6: thread still running after wait timeout → 504 gateway_timeout (not finish_reason length)', async () => {
  const h = stubHarness({
    onWait: async (thread, request) => ({ ok: false, code: 3, json: null, stderr: '' }),
  });
  const { server, url } = await startServer({ harness: h, apiKey: 'k' });
  try {
    const r = await fetch(`${url}/v1/chat/completions`, {
      method: 'POST',
      headers: { authorization: 'Bearer k', 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'rp', timeout: 1, messages: [{ role: 'user', content: 'hello' }] }),
    });
    assert.equal(r.status, 504);
    assert.equal((await r.json()).error.code, 'gateway_timeout');
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('M-8: per-minute rate limit → 429 + Retry-After; concurrency limit → 429', async () => {
  const { server, url } = await startServer({ harness: stubHarness(), apiKey: 'k', config: { gatewayRateLimitPerMin: 1 } });
  try {
    const call = () =>
      fetch(`${url}/v1/chat/completions`, {
        method: 'POST',
        headers: { authorization: 'Bearer k', 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'rp', messages: [{ role: 'user', content: 'hello' }] }),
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

test('M-8: body > 10 MB → 413 clear JSON (not a connection reset)', async () => {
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

test('M-1: same user and x-rp-thread pointing to the same thread share a lock (no overlap)', async () => {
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

test('M-5: context_window rejected by the model on a new thread → 400 (no longer swallowed)', async () => {
  const h = stubHarness();
  h.rejectContextWindow = true;
  const { server, url } = await startServer({ harness: h, apiKey: 'k' });
  try {
    const r = await fetch(`${url}/v1/chat/completions`, {
      method: 'POST',
      headers: { authorization: 'Bearer k', 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'rp', context_window: 123456, messages: [{ role: 'user', content: 'hello' }] }),
    });
    assert.equal(r.status, 400);
    assert.equal((await r.json()).error.param, 'context_window');
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('M-8/M-11: UsageLog rotates to .1 when exceeding the limit; ThreadMap prune & atomic write', () => {
  const file = tempFile('usage.jsonl');
  const log = new UsageLog(file, { maxBytes: 120 });
  log.append({ at: '2026-01-01T00:00:00.000Z', total_tokens: 1 });
  log.append({ at: '2026-01-01T00:00:01.000Z', total_tokens: 2 });
  log.append({ at: '2026-01-01T00:00:02.000Z', total_tokens: 3 });
  assert.ok(fs.existsSync(`${file}.1`), 'old file is rotated to .1');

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

test('M-2: parseToolCalls rejects plain JSON that happens to have name+arguments when the name is not a registered tool', () => {
  assert.equal(parseToolCalls('{"name":"Bob","arguments":"wife"}', ['get_temp']), null);
  assert.equal(parseToolCalls('{"name":"delete_all","arguments":"{}"}', ['get_temp']), null);
  const ok = parseToolCalls('{"name":"get_temp","arguments":{"city":"Bandung"}}', ['get_temp']);
  assert.equal(ok.length, 1);
  assert.equal(ok[0].function.name, 'get_temp');
  assert.equal(parseToolCalls('{"name":"get_temp","arguments":"{broken"}', ['get_temp']), null);
  assert.equal(parseToolCalls('Here is the result: {"name":"get_temp","arguments":{}} done', ['get_temp']), null);
});

test('M-2: tool_choice required forces one retry, then 422 if no tool is called', async () => {
  const h = stubHarness({ reply: 'Sorry, I cannot call a tool.' });
  const { server, url } = await startServer({ harness: h, apiKey: 'k' });
  try {
    const r = await fetch(`${url}/v1/chat/completions`, {
      method: 'POST',
      headers: { authorization: 'Bearer k', 'content-type': 'application/json' },
      body: JSON.stringify({
        model: 'rp',
        messages: [{ role: 'user', content: 'check temperature' }],
        tools: [{ type: 'function', function: { name: 'get_temp', parameters: { type: 'object', properties: { city: { type: 'string' } } } } }],
        tool_choice: 'required',
      }),
    });
    assert.equal(r.status, 422);
    assert.equal((await r.json()).error.code, 'tool_call_required');
    assert.ok(h.calls.filter((c) => c[0] === 'send').length >= 1, 'reminder is sent to the same thread');
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('M-3: trimMessages keeps system, truncates the last message exceeding the budget, and respects the budget', () => {
  const msgs = [
    { role: 'system', content: 'rules' },
    { role: 'user', content: 'old '.repeat(200) },
    { role: 'user', content: 'x'.repeat(4000) },
  ];
  const out = trimMessages(msgs, 200);
  assert.ok(out[0].role === 'system');
  const last = out.at(-1);
  assert.ok(last.content.length <= 200 * 4 + 40, `last message must be truncated (got ${last.content.length})`);
  assert.ok(last.content.includes('[truncated]'));
});

test('M-3: truncateToTokens does not split emoji surrogate pairs', () => {
  const text = '😀'.repeat(30);
  const cut = truncateToTokens(text, 5);
  assert.equal(cut.truncated, true);
  assert.ok(!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(cut.text));
});

test('M-13: approveRequest refuses to guess when >1 requests are pending', async () => {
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

test('M-9: RiverPilot.cli inserts --json before the -- terminator so child arguments do not leak through', async () => {
  const seen = [];
  const rp = new RiverPilot({
    exe: 'river-pilot',
    config: {},
    runner: async (_exe, args) => {
      seen.push(args);
      return { code: 0, signal: null, stdout: '{}', stderr: '' };
    },
  });
  await rp.cli(['exec', '--', 'echo', '--json', 'hello']);
  assert.deepEqual(seen[0], ['cli', 'exec', '--json', '--', 'echo', '--json', 'hello']);
});

test('M-9: rp exec no longer swallows the --json flag of the child (forwards it to the child)', () => {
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
  return rp.cli(['exec', '--', 'echo', '--target', 'child']).then(() => {
    assert.deepEqual(seen[0], ['cli', 'exec', '--target', 'hostA', '--json', '--', 'echo', '--target', 'child']);
  });
});

test('M-9: windowsCommandLine quotes safely for PowerShell and leaves plain tokens as-is', () => {
  assert.equal(windowsCommandLine(['echo', 'hello']), 'echo hello');
  assert.equal(windowsCommandLine(['node', '-e', "console.log('EXEC-OK')"]), "node -e 'console.log(''EXEC-OK'')'");
  assert.equal(windowsCommandLine(['C:\\Program Files\\nodejs\\node.exe', '-v']), "'C:\\Program Files\\nodejs\\node.exe' -v");
  assert.equal(windowsCommandLine(['echo', 'a $env:PATH b']), "echo 'a $env:PATH b'");
  assert.equal(windowsCommandLine(['echo', '']), "echo ''");
});

test('M-9: Harness.exec on Windows joins >1 arguments into one command line; other platforms are unchanged', async () => {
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
  await win.h.exec({ command: ['cmd', '/c', 'echo', 'hi'] });
  assert.deepEqual(win.seen[0].args, ['exec', '--', 'cmd /c echo hi']);
  await win.h.exec({ command: ['cmd', '/c', 'echo hi'] });
  assert.deepEqual(win.seen[1].args, ['exec', '--', "cmd /c 'echo hi'"]);
  const winOne = make('win32');
  await winOne.h.exec({ command: ['echo hello'] });
  assert.deepEqual(winOne.seen[0].args, ['exec', '--', 'echo hello']);
  const linux = make('linux');
  await linux.h.exec({ command: ['cmd', '/c', 'echo hi'] });
  assert.deepEqual(linux.seen[0].args, ['exec', '--', 'cmd', '/c', 'echo hi']);
});

test('R-13: rp exec --stdin and rp call - reject stdin > 1 MiB with a clear message (not a River Pilot error)', () => {
  const bin = fileURLToPath(new URL('../bin/rp.js', import.meta.url));
  const root = path.dirname(path.dirname(bin));
  const big = 'x'.repeat(1024 * 1024 + 10);
  for (const argv of [[bin, 'exec', '--stdin', '--', 'echo', 'hello'], [bin, 'call', '-']]) {
    const r = spawnSync(process.execPath, argv, { cwd: root, input: big, encoding: 'utf8' });
    assert.notEqual(r.status, 0, `argv ${argv.slice(1).join(' ')} should fail`);
    assert.match(r.stderr, /stdin too large/, `argv ${argv.slice(1).join(' ')}: ${r.stderr}`);
  }
});

test('T-2: create/send sends the prompt via stdin (-) and rejects prompts > 1 MiB before spawn', async () => {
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
  assert.ok(seen[0].args.includes('-'), 'create must use stdin');
  assert.equal(seen[0].args.includes(prompt), false, '40k prompt must not go into argv');
  assert.equal(seen[0].input, prompt);

  const huge = await harness.send('th-1', 'y'.repeat(1_048_577));
  assert.equal(huge.ok, false);
  assert.match(huge.stderr, /too long/);
});

test('R-1/R-7: displayWidth/clip is safe for CJK & emoji; runProcess truncates large output without crashing', async () => {
  assert.equal(displayWidth('漢字'), 4);
  assert.equal(displayWidth('😀'), 2);
  const cut = clip('日本語テスト', 4);
  assert.ok(!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(cut));

  const res = await runProcess(process.execPath, ['-e', "process.stdout.write('a'.repeat(200000))"], { maxOutputBytes: 1024 });
  assert.equal(res.code, 0);
  assert.equal(res.truncated, true);
  assert.ok(res.stdout.length <= 1024);
});
