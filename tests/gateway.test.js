import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  createGatewayServer,
  mapEffort,
  effortFromThinking,
  resolveEffort,
  buildPrompt,
  contentText,
  parseToolCalls,
  normalizeTools,
  normalizeToolChoice,
  truncateToTokens,
  trimMessages,
  usageFrom,
  UsageLog,
  ThreadMap,
} from '../src/gateway.js';

function tempMapFile(name) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rp-gw-'));
  return path.join(dir, `${name}.json`);
}

function stubHarness({ threads = [], reply = 'Halo dari River Pilot', waitOutcome = null, delayMs = 0, reasoning = '' } = {}) {
  const calls = [];
  let idCounter = 0;
  const state = { active: 0, peak: 0 };
  const harness = {
    threads: threads.map((t) => ({ ...t })),
    calls,
    state,
    async threadList() {
      calls.push(['threadList']);
      return { ok: true, code: 0, json: harness.threads };
    },
    async models() {
      return {
        ok: true,
        code: 0,
        json: { models: [{ id: 'river/deepseek-ai/DeepSeek-V4.1-Flash-1214', provider: 'river', api: 'responses', efforts: ['low', 'high', 'max'], offer: { badge: 'Free' } }] },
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
      return { ok: true, code: 0, json: { threadId: thread, requestId: `req-${idCounter}` } };
    },
    async wait(thread, request, opts) {
      calls.push(['wait', thread, request, opts]);
      state.active += 1;
      state.peak = Math.max(state.peak, state.active);
      if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));
      state.active -= 1;
      if (waitOutcome === 'timeout') return { ok: false, code: 3, json: null, stderr: '' };
      if (waitOutcome === 'needs') {
        return {
          ok: false,
          code: 2,
          json: { state: 'waiting', outcome: 'needs_you', reply: '', question: { id: 'q1', question: 'Pakai opsi A?' }, approval: null },
          stderr: '',
        };
      }
      return { ok: true, code: 0, json: { state: 'completed', outcome: 'replied', reply: typeof reply === 'function' ? reply(thread, request) : reply, threadId: thread, requestId: request } };
    },
    async transcript(thread) {
      calls.push(['transcript', thread]);
      return { ok: true, code: 0, json: { items: reasoning ? [{ id: 'rs_1', threadId: thread, kind: 'reasoning', text: reasoning, at: '2999-01-01T00:00:00.000Z' }] : [] } };
    },
    async setModel(thread, opts) {
      calls.push(['setModel', thread, opts]);
      return { ok: true, code: 0, json: { id: thread, ...opts } };
    },
    async act(name, fields) {
      calls.push(['act', name, fields]);
      return { ok: true, code: 0, json: {} };
    },
  };
  return harness;
}

async function startServer(opts) {
  const server = createGatewayServer({
    config: { gatewayThread: 'OpenAI Gateway' },
    threadMapFile: opts.threadMapFile ?? tempMapFile('threads'),
    usageLogFile: opts.usageLogFile ?? tempMapFile('usage'),
    // Tanpa apiKey: butuh allowNoAuth eksplisit (K-1). Pengujian lama memakai mode ini.
    allowNoAuth: opts.allowNoAuth ?? !opts.apiKey,
    ...opts,
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  // Tutup koneksi keep-alive agar `server.close()` tidak menunggu undici
  const close = server.close.bind(server);
  server.close = (cb) => {
    server.closeAllConnections?.();
    return close(cb);
  };
  const { port } = server.address();
  return { server, url: `http://127.0.0.1:${port}` };
}

async function post(url, body, headers = {}) {
  return fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
}

test('post /v1/chat/completions membentuk jawaban OpenAI; mode shared memakai ulang thread', async () => {
  const mapFile = tempMapFile('map');
  const h = stubHarness();
  const { server, url } = await startServer({ harness: h, apiKey: 'secret', threadMapFile: mapFile, config: { gatewayThread: 'OpenAI Gateway', gatewayThreadMode: 'shared' } });
  try {
    const res = await post(
      `${url}/v1/chat/completions`,
      { model: 'river/deepseek-ai/DeepSeek-V4.1-Flash-1214', messages: [{ role: 'user', content: 'Halo!' }], reasoning_effort: 'medium' },
      { Authorization: 'Bearer secret' },
    );
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.object, 'chat.completion');
    assert.equal(body.choices[0].message.role, 'assistant');
    assert.equal(body.choices[0].message.content, 'Halo dari River Pilot');
    assert.equal(body.choices[0].finish_reason, 'stop');
    assert.equal(body.x_river_pilot.thread_id, 'thread-1');
    assert.ok(body.usage.total_tokens > 0);
    assert.equal(body.usage.prompt_tokens_details.cached_tokens, 0);
    assert.equal(typeof body.usage.completion_tokens_details.reasoning_tokens, 'number');
    const createCall = h.calls.find((c) => c[0] === 'create');
    assert.equal(createCall[2].model, 'river/deepseek-ai/DeepSeek-V4.1-Flash-1214');
    // T-4: medium dipetakan ke level terdekat yang didukung model (low/high/max → high)
    assert.equal(createCall[2].effort, 'high');
    assert.equal(createCall[2].title, 'OpenAI Gateway');

    // permintaan kedua: thread bersama sudah ada → `send`, bukan `create` lagi
    const res2 = await post(
      `${url}/v1/chat/completions`,
      { model: 'river/deepseek-ai/DeepSeek-V4.1-Flash-1214', messages: [{ role: 'user', content: 'Lagi' }] },
      { Authorization: 'Bearer secret' },
    );
    assert.equal(res2.status, 200);
    const body2 = await res2.json();
    assert.equal(body2.x_river_pilot.thread_id, 'thread-1');
    assert.ok(h.calls.some((c) => c[0] === 'send' && c[1] === 'thread-1'));
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('auth: tanpa header Bearer yang cocok → 401 OpenAI error', async () => {
  const h = stubHarness();
  const { server, url } = await startServer({ harness: h, apiKey: 'secret', threadMapFile: tempMapFile('auth') });
  try {
    const noAuth = await post(`${url}/v1/chat/completions`, { messages: [{ role: 'user', content: 'x' }] });
    assert.equal(noAuth.status, 401);
    const body = await noAuth.json();
    assert.equal(body.error.type, 'authentication_error');
    const wrong = await post(`${url}/v1/chat/completions`, { messages: [{ role: 'user', content: 'x' }] }, { Authorization: 'Bearer salah' });
    assert.equal(wrong.status, 401);
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('tanpa apiKey: permintaan diterima tanpa Authorization', async () => {
  const h = stubHarness();
  const { server, url } = await startServer({ harness: h, apiKey: '', threadMapFile: tempMapFile('noauth') });
  try {
    const res = await post(`${url}/v1/chat/completions`, { messages: [{ role: 'user', content: 'x' }] });
    assert.equal(res.status, 200);
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('stream: true → SSE chunk yang valid dan diakhiri [DONE]', async () => {
  const h = stubHarness({ reply: 'jawaban streaming' });
  const { server, url } = await startServer({ harness: h, threadMapFile: tempMapFile('stream') });
  try {
    const res = await post(`${url}/v1/chat/completions`, { messages: [{ role: 'user', content: 'x' }], stream: true });
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /text\/event-stream/);
    const text = await res.text();
    const lines = text.split('\n\n').filter(Boolean).map((l) => l.replace(/^data: /, ''));
    assert.equal(lines[lines.length - 1], '[DONE]');
    const chunks = lines.slice(0, -1).map((l) => JSON.parse(l));
    assert.equal(chunks[0].choices[0].delta.role, 'assistant');
    assert.equal(chunks[1].choices[0].delta.content, 'jawaban streaming');
    assert.equal(chunks[2].choices[0].finish_reason, 'stop');
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('x-rp-thread mengarahkan ke thread yang ada', async () => {
  const h = stubHarness({ threads: [{ id: 'existing-123', title: 'Thread lain' }] });
  const { server, url } = await startServer({ harness: h, threadMapFile: tempMapFile('hint') });
  try {
    const res = await post(`${url}/v1/chat/completions`, { messages: [{ role: 'user', content: 'x' }] }, { 'x-rp-thread': 'existing-123' });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.x_river_pilot.thread_id, 'existing-123');
    assert.ok(h.calls.some((c) => c[0] === 'send' && c[1] === 'existing-123'));
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('user berbeda → thread berbeda lewat peta', async () => {
  const h = stubHarness();
  const mapFile = tempMapFile('users');
  const { server, url } = await startServer({ harness: h, threadMapFile: mapFile });
  try {
    const a1 = await (await post(`${url}/v1/chat/completions`, { messages: [{ role: 'user', content: 'a' }], user: 'alice' })).json();
    const a2 = await (await post(`${url}/v1/chat/completions`, { messages: [{ role: 'user', content: 'b' }], user: 'alice' })).json();
    const b1 = await (await post(`${url}/v1/chat/completions`, { messages: [{ role: 'user', content: 'c' }], user: 'bob' })).json();
    assert.equal(a1.x_river_pilot.thread_id, a2.x_river_pilot.thread_id);
    assert.notEqual(a1.x_river_pilot.thread_id, b1.x_river_pilot.thread_id);
    assert.equal(h.calls.filter((c) => c[0] === 'create').length, 2);
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('timeout thread → 504 gateway_timeout, bukan finish_reason length (M-6)', async () => {
  const h = stubHarness({ waitOutcome: 'timeout' });
  const { server, url } = await startServer({ harness: h, threadMapFile: tempMapFile('timeout') });
  try {
    const res = await post(`${url}/v1/chat/completions`, { messages: [{ role: 'user', content: 'x' }] });
    assert.equal(res.status, 504);
    const body = await res.json();
    assert.equal(body.error.code, 'gateway_timeout');
    assert.equal(body.error.type, 'timeout_error');
    assert.equal(body.x_river_pilot.outcome, 'timeout');
    assert.ok(body.x_river_pilot.thread_id);
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('GET /v1/models mengembalikan format OpenAI', async () => {
  const h = stubHarness();
  const { server, url } = await startServer({ harness: h, apiKey: 'k', threadMapFile: tempMapFile('models') });
  try {
    const res = await fetch(`${url}/v1/models`, { headers: { Authorization: 'Bearer k' } });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.object, 'list');
    assert.equal(body.data[0].id, 'river/deepseek-ai/DeepSeek-V4.1-Flash-1214');
    assert.equal(body.data[0].object, 'model');
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('POST /v1/completions (legacy) juga bekerja', async () => {
  const h = stubHarness({ reply: 'teks' });
  const { server, url } = await startServer({ harness: h, threadMapFile: tempMapFile('cmpl') });
  try {
    const res = await post(`${url}/v1/completions`, { model: 'river/deepseek-ai/DeepSeek-V4.1-Flash-1214', prompt: 'Halo' });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.object, 'text_completion');
    assert.equal(body.choices[0].text, 'teks');
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('body bukan JSON / tanpa messages → 400 OpenAI error', async () => {
  const h = stubHarness();
  const { server, url } = await startServer({ harness: h, threadMapFile: tempMapFile('errors') });
  try {
    const bad = await fetch(`${url}/v1/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: 'bukan json' });
    assert.equal(bad.status, 400);
    assert.equal((await bad.json()).error.type, 'invalid_request_error');
    const empty = await post(`${url}/v1/chat/completions`, {});
    assert.equal(empty.status, 400);
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('GET /health tanpa auth', async () => {
  const { server, url } = await startServer({ harness: stubHarness(), apiKey: 'k', threadMapFile: tempMapFile('health') });
  try {
    const res = await fetch(`${url}/health`);
    assert.equal(res.status, 200);
    assert.equal((await res.json()).status, 'ok');
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('mapEffort, buildPrompt, contentText', () => {
  assert.equal(mapEffort('minimal'), 'low');
  assert.equal(mapEffort('medium'), 'medium');
  assert.equal(mapEffort('xhigh'), 'max');
  assert.equal(mapEffort('high'), 'high');
  assert.equal(mapEffort(undefined), undefined);
  assert.equal(contentText([{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }]), 'a\nb');
  const prompt = buildPrompt([
    { role: 'system', content: 'Jawab singkat' },
    { role: 'user', content: 'Halo' },
  ]);
  assert.match(prompt, /Instruksi sistem dari klien/);
  assert.match(prompt, /Jawab singkat/);
  assert.match(prompt, /Halo$/);
});

test('thinking:false menurunkan effort ke low', async () => {
  const h = stubHarness();
  const { server, url } = await startServer({ harness: h, threadMapFile: tempMapFile('thinking') });
  try {
    await post(`${url}/v1/chat/completions`, { messages: [{ role: 'user', content: 'x' }], thinking: false });
    const createCall = h.calls.find((c) => c[0] === 'create');
    assert.equal(createCall[2].effort, 'low');
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('effortFromThinking & resolveEffort: thinking/reasoning → low|medium|high|max', () => {
  assert.equal(effortFromThinking(false), 'low');
  assert.equal(effortFromThinking(true), 'high');
  assert.equal(effortFromThinking({ type: 'disabled' }), 'low');
  assert.equal(effortFromThinking({ type: 'enabled' }), 'high');
  assert.equal(effortFromThinking({ type: 'enabled', budget_tokens: 1024 }), 'low');
  assert.equal(effortFromThinking({ budget_tokens: 4096 }), 'medium');
  assert.equal(effortFromThinking({ budget_tokens: 20000 }), 'high');
  assert.equal(effortFromThinking({ budget_tokens: 50000 }), 'max');
  assert.equal(effortFromThinking({ enabled: false }), 'low');
  assert.equal(effortFromThinking({ effort: 'medium' }), 'medium');
  assert.equal(effortFromThinking({ effort: 'max' }), 'max');
  assert.equal(effortFromThinking(undefined), undefined);
  assert.equal(mapEffort('MEDIUM'), 'medium');
  // eksplisit menang atas thinking
  assert.equal(resolveEffort({ reasoning_effort: 'high', thinking: false }), 'high');
  assert.equal(resolveEffort({ reasoning: { effort: 'low' } }), 'low');
  assert.equal(resolveEffort({ reasoning: { enabled: false } }), 'low');
  assert.equal(resolveEffort({ thinking: true }), 'high');
  assert.equal(resolveEffort({ reasoning_effort: 'none' }), 'low');
  assert.equal(resolveEffort({}, { effort: 'max' }), 'max');
  assert.equal(resolveEffort({}), undefined);
});

test('thinking:true menaikkan effort ke high lewat gateway', async () => {
  const h = stubHarness();
  const { server, url } = await startServer({ harness: h, threadMapFile: tempMapFile('thinking-on') });
  try {
    const res = await post(`${url}/v1/chat/completions`, { messages: [{ role: 'user', content: 'x' }], thinking: true });
    assert.equal(res.status, 200);
    const createCall = h.calls.find((c) => c[0] === 'create');
    assert.equal(createCall[2].effort, 'high');
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('thread minta izin (exit 2) → outcome needs_you dengan question, bukan 502', async () => {
  const h = stubHarness({ waitOutcome: 'needs' });
  const { server, url } = await startServer({ harness: h, threadMapFile: tempMapFile('needs') });
  try {
    const res = await post(`${url}/v1/chat/completions`, { messages: [{ role: 'user', content: 'x' }] });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.x_river_pilot.outcome, 'needs_you');
    assert.equal(body.x_river_pilot.question.id, 'q1');
    assert.match(body.choices[0].message.content, /menunggu jawaban/);
    assert.match(body.choices[0].message.content, /Pakai opsi A\?/);
    assert.equal(body.choices[0].finish_reason, 'stop');
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('5 permintaan bersamaan tanpa user → 5 thread & 5 completion id berbeda, berjalan paralel', async () => {
  const h = stubHarness({ delayMs: 40 });
  const { server, url } = await startServer({ harness: h });
  try {
    const results = await Promise.all(
      Array.from({ length: 5 }, (_, i) => post(`${url}/v1/chat/completions`, { messages: [{ role: 'user', content: `pesan ${i}` }] }).then((r) => r.json())),
    );
    const threadIds = results.map((r) => r.x_river_pilot.thread_id);
    assert.equal(new Set(threadIds).size, 5, 'setiap permintaan dapat thread sendiri');
    assert.equal(new Set(results.map((r) => r.id)).size, 5, 'setiap permintaan dapat completion id sendiri');
    assert.equal(h.calls.filter((c) => c[0] === 'create').length, 5);
    assert.ok(h.state.peak >= 2, `thread berjalan paralel (puncak ${h.state.peak})`);
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('conversation_id sama → thread sama dan diserialkan; berbeda → paralel', async () => {
  const h = stubHarness({ delayMs: 25 });
  const { server, url } = await startServer({ harness: h });
  try {
    const two = await Promise.all(
      [1, 2].map((i) => post(`${url}/v1/chat/completions`, { messages: [{ role: 'user', content: `x ${i}` }], conversation_id: 'conv-1' }).then((r) => r.json())),
    );
    assert.equal(two[0].x_river_pilot.thread_id, two[1].x_river_pilot.thread_id);
    assert.equal(h.calls.filter((c) => c[0] === 'create').length, 1, 'hanya satu thread dibuat untuk conv-1');
    assert.equal(h.calls.filter((c) => c[0] === 'send').length, 1);
    assert.equal(h.state.peak, 1, 'satu percakapan tidak tumpang tindih');

    // dua percakapan berbeda berjalan bersamaan
    h.state.peak = 0;
    await Promise.all([
      post(`${url}/v1/chat/completions`, { messages: [{ role: 'user', content: 'a' }], conversation_id: 'conv-2' }),
      post(`${url}/v1/chat/completions`, { messages: [{ role: 'user', content: 'b' }], conversation_id: 'conv-3' }),
    ]);
    assert.equal(h.state.peak, 2);
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('reasoning: default config gatewayEffort dipakai; eksplisit menang; medium didukung', async () => {
  const h = stubHarness();
  const { server, url } = await startServer({ harness: h, config: { gatewayThread: 'G', gatewayThreadMode: 'shared', gatewayEffort: 'low', gatewayModel: 'river/default' } });
  try {
    // tanpa reasoning_effort → pakai gatewayEffort
    const first = await (await post(`${url}/v1/chat/completions`, { messages: [{ role: 'user', content: 'a' }] })).json();
    assert.equal(first.choices[0].message.reasoning_effort, 'low');
    assert.equal(h.calls.find((c) => c[0] === 'create')[2].effort, 'low');
    assert.equal(h.calls.find((c) => c[0] === 'create')[2].model, 'river/default');

    const second = await (await post(`${url}/v1/chat/completions`, { messages: [{ role: 'user', content: 'b' }], reasoning_effort: 'medium' })).json();
    assert.equal(second.choices[0].message.reasoning_effort, 'medium');
    const third = await (await post(`${url}/v1/chat/completions`, { messages: [{ role: 'user', content: 'c' }], reasoning: { effort: 'high' } })).json();
    assert.equal(third.choices[0].message.reasoning_effort, 'high');
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('max_tokens memotong keluaran dan menandai finish_reason=length', async () => {
  const h = stubHarness({ reply: 'kata '.repeat(80).trim() });
  const { server, url } = await startServer({ harness: h });
  try {
    const res = await post(`${url}/v1/chat/completions`, { messages: [{ role: 'user', content: 'panjang' }], max_tokens: 5 });
    const body = await res.json();
    const content = body.choices[0].message.content;
    assert.ok(content.length <= 20, `panjang ${content.length} harus <= 20 karakter (5 token)`);
    assert.equal(body.choices[0].finish_reason, 'length');
    assert.equal(body.x_river_pilot.truncated, true);
    const createCall = h.calls.find((c) => c[0] === 'create');
    assert.match(createCall[1], /\[Batas keluaran\]/);
    assert.match(createCall[1], /maksimal 5 token/);

    // max_completion_tokens juga dikenali
    const res2 = await post(`${url}/v1/chat/completions`, { messages: [{ role: 'user', content: 'x' }], max_completion_tokens: 1000 });
    const body2 = await res2.json();
    assert.equal(body2.choices[0].finish_reason, 'stop');
    assert.equal(body2.choices[0].message.content, 'kata '.repeat(80).trim());
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('context_window: diminta → dipangkas di prompt dan diteruskan ke set_model thread', async () => {
  const h = stubHarness();
  const { server, url } = await startServer({ harness: h });
  try {
    const res = await post(`${url}/v1/chat/completions`, {
      messages: [
        { role: 'system', content: 'Aturan tetap' },
        { role: 'user', content: 'pesan lama '.repeat(50) },
        { role: 'assistant', content: 'jawaban lama '.repeat(50) },
        { role: 'user', content: 'pertanyaan terbaru' },
      ],
      context_window: 200000,
    });
    assert.equal(res.status, 200);
    const createCall = h.calls.find((c) => c[0] === 'create');
    assert.match(createCall[1], /Aturan tetap/);
    assert.match(createCall[1], /pertanyaan terbaru$/);
    const setModelCall = h.calls.find((c) => c[0] === 'setModel');
    assert.ok(setModelCall, 'context window diteruskan ke thread');
    assert.deepEqual(setModelCall[2], { contextWindow: 200000 });
    const placement = h.calls.find((c) => c[0] === 'act' && c[1] === 'set_placement');
    assert.equal(placement[2].placement, 'backlog');
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('context_window ditolak model → 400 dengan pesan upstream', async () => {
  const h = stubHarness();
  h.setModel = async () => ({ ok: false, code: 1, json: { error: 'Context window 12345 is not supported' }, stderr: '' });
  const { server, url } = await startServer({ harness: h });
  try {
    const res = await post(`${url}/v1/chat/completions`, { messages: [{ role: 'user', content: 'x' }], user: 'budi', context_window: 64000 });
    // M-5: pada thread baru pun kegagalan set_model tidak lagi ditelan → 400
    assert.equal(res.status, 400);
    const body = await res.json();
    assert.equal(body.error.param, 'context_window');
    assert.match(body.error.message, /not supported/);
    const res2 = await post(`${url}/v1/chat/completions`, { messages: [{ role: 'user', content: 'y' }], user: 'budi', context_window: 12345 });
    assert.equal(res2.status, 400);
    const body2 = await res2.json();
    assert.equal(body2.error.param, 'context_window');
    assert.match(body2.error.message, /not supported/);
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('tools: definisi fungsi masuk prompt; balasan JSON → tool_calls OpenAI', async () => {
  const reply = JSON.stringify({ tool_calls: [{ name: 'get_cuaca', arguments: { kota: 'Bandung' } }] });
  const h = stubHarness({ reply });
  const { server, url } = await startServer({ harness: h });
  try {
    const res = await post(`${url}/v1/chat/completions`, {
      messages: [{ role: 'user', content: 'Cuaca Bandung?' }],
      tools: [{ type: 'function', function: { name: 'get_cuaca', description: 'cuaca terkini', parameters: { type: 'object', properties: { kota: { type: 'string' } } } } }],
      tool_choice: 'auto',
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    const msg = body.choices[0].message;
    assert.equal(body.choices[0].finish_reason, 'tool_calls');
    assert.equal(msg.content, null);
    assert.equal(msg.tool_calls.length, 1);
    assert.equal(msg.tool_calls[0].type, 'function');
    assert.equal(msg.tool_calls[0].function.name, 'get_cuaca');    
    assert.deepEqual(JSON.parse(msg.tool_calls[0].function.arguments), { kota: 'Bandung' });
    assert.match(msg.tool_calls[0].id, /^call_/);
    const prompt = h.calls.find((c) => c[0] === 'create')[1];
    assert.match(prompt, /get_cuaca/);
    assert.match(prompt, /cuaca terkini/);
    assert.match(prompt, /tool_calls/);
    assert.ok(body.x_river_pilot.tools.includes('get_cuaca'));

    // tool_choice none → tools tidak ditawarkan
    await post(`${url}/v1/chat/completions`, { messages: [{ role: 'user', content: 'x' }], tools: [{ type: 'function', function: { name: 'get_cuaca' } }], tool_choice: 'none' });
    const lastCreate = h.calls.filter((c) => c[0] === 'create').pop();
    assert.ok(!/get_cuaca/.test(lastCreate[1]), 'tools tidak boleh masuk prompt saat tool_choice=none');
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('tools: riwayat role=tool dan assistant.tool_calls ikut jadi prompt', async () => {
  const h = stubHarness({ reply: 'Di Bandung cerah 30°C.' });
  const { server, url } = await startServer({ harness: h });
  try {
    const res = await post(`${url}/v1/chat/completions`, {
      messages: [
        { role: 'user', content: 'Cuaca Bandung?' },
        { role: 'assistant', content: null, tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'get_cuaca', arguments: '{"kota":"Bandung"}' } }] },
        { role: 'tool', tool_call_id: 'call_1', name: 'get_cuaca', content: 'cerah 30C' },
      ],
      tools: [{ type: 'function', function: { name: 'get_cuaca', parameters: { type: 'object' } } }],
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.choices[0].message.content, 'Di Bandung cerah 30°C.');
    assert.equal(body.choices[0].finish_reason, 'stop');
    const prompt = h.calls.find((c) => c[0] === 'create')[1];
    assert.match(prompt, /\[Pesan pengguna\]\nCuaca Bandung\?/);
    assert.match(prompt, /get_cuaca\(\{"kota":"Bandung"\}\)/);
    assert.match(prompt, /\[Hasil alat get_cuaca\]/);
    assert.match(prompt, /cerah 30C/);
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('stream dengan tool_calls dan stream_options.include_usage', async () => {
  const reply = JSON.stringify({ tool_calls: [{ name: 'cari', arguments: { q: 'x' } }] });
  const h = stubHarness({ reply });
  const { server, url } = await startServer({ harness: h });
  try {
    const res = await post(`${url}/v1/chat/completions`, {
      messages: [{ role: 'user', content: 'cari' }],
      tools: [{ type: 'function', function: { name: 'cari', parameters: { type: 'object' } } }],
      stream: true,
      stream_options: { include_usage: true },
    });
    const text = await res.text();
    const lines = text.split('\n\n').filter(Boolean).map((l) => l.replace(/^data: /, ''));
    assert.equal(lines[lines.length - 1], '[DONE]');
    const chunks = lines.slice(0, -1).map((l) => JSON.parse(l));
    const deltaTool = chunks.find((c) => c.choices[0]?.delta?.tool_calls);
    assert.equal(deltaTool.choices[0].delta.tool_calls[0].function.name, 'cari');
    const finish = chunks.find((c) => c.choices[0]?.finish_reason);
    assert.equal(finish.choices[0].finish_reason, 'tool_calls');
    const usageChunk = chunks[chunks.length - 1];
    assert.deepEqual(usageChunk.choices, []);
    assert.ok(usageChunk.usage.total_tokens > 0);
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('POST /v1/responses: input string + instructions → objek response resmi', async () => {
  const h = stubHarness({ reply: 'Empat' });
  const { server, url } = await startServer({ harness: h });
  try {
    const res = await post(`${url}/v1/responses`, {
      model: 'river/deepseek-ai/DeepSeek-V4.1-Flash-1214',
      instructions: 'Jawab satu kata',
      input: 'Berapa 2+2?',
      reasoning: { effort: 'medium' },
      max_output_tokens: 50,
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.object, 'response');
    assert.equal(body.status, 'completed');
    assert.equal(body.output[0].type, 'message');
    assert.equal(body.output[0].content[0].type, 'output_text');
    assert.equal(body.output_text, 'Empat');
    assert.ok(body.usage.input_tokens > 0);
    assert.ok(body.usage.output_tokens > 0);
    assert.equal(typeof body.usage.input_tokens_details.cached_tokens, 'number');
    const createCall = h.calls.find((c) => c[0] === 'create');
    assert.equal(createCall[2].effort, 'high'); // medium → high (level terdekat yang didukung)
    assert.match(createCall[1], /Jawab satu kata/);
    assert.match(createCall[1], /Berapa 2\+2\?/);
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('POST /v1/responses stream + function_call', async () => {
  const reply = JSON.stringify({ tool_calls: [{ name: 'cari', arguments: { q: 'berita' } }] });
  const h = stubHarness({ reply });
  const { server, url } = await startServer({ harness: h });
  try {
    const res = await post(`${url}/v1/responses`, {
      input: [{ role: 'user', content: [{ type: 'input_text', text: 'Cari berita' }] }],
      tools: [{ type: 'function', name: 'cari', parameters: { type: 'object' } }],
      stream: true,
    });
    const text = await res.text();
    assert.match(text, /event: response.created/);
    assert.match(text, /event: response.output_item.done/);
    assert.match(text, /event: response.completed/);
    assert.match(text, /"type":"function_call"/);
    assert.match(text, /"name":"cari"/);
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('catatan token: usage.jsonl + GET /v1/usage merekap per model & user', async () => {
  const usageFile = tempMapFile('usage-rekap');
  const h = stubHarness({ reply: 'Balasan uji', reasoning: 'Berpikir sejenak tentang jawaban' });
  const { server, url } = await startServer({ harness: h, apiKey: 'k', usageLogFile: usageFile });
  try {
    await post(`${url}/v1/chat/completions`, { model: 'river/deepseek-ai/DeepSeek-V4.1-Flash-1214', messages: [{ role: 'user', content: 'Halo' }], user: 'alice' }, { Authorization: 'Bearer k' });
    await post(`${url}/v1/chat/completions`, { model: 'river/deepseek-ai/DeepSeek-V4.1-Flash-1214', messages: [{ role: 'user', content: 'Hai' }], user: 'bob' }, { Authorization: 'Bearer k' });
    const rows = new UsageLog(usageFile).entries();
    assert.equal(rows.length, 2);
    assert.equal(rows[0].user, 'alice');
    assert.ok(rows[0].prompt_tokens > 0);
    assert.ok(rows[0].completion_tokens > 0);
    assert.ok(rows[0].reasoning_tokens > 0, 'token reasoning ikut dicatat');
    assert.equal(rows[0].cached_tokens, 0);
    assert.equal(rows[0].estimated, true);
    assert.ok(rows[0].duration_ms >= 0);

    const summary = await (await fetch(`${url}/v1/usage`, { headers: { Authorization: 'Bearer k' } })).json();
    assert.equal(summary.requests, 2);
    assert.equal(summary.by_model['river/deepseek-ai/DeepSeek-V4.1-Flash-1214'].requests, 2);
    assert.equal(summary.by_user.alice.requests, 1);
    assert.equal(summary.by_user.bob.requests, 1);
    assert.ok(summary.reasoning_tokens > 0);
    assert.equal(summary.prompt_tokens + summary.completion_tokens, summary.total_tokens);

    const noAuth = await fetch(`${url}/v1/usage`);
    assert.equal(noAuth.status, 401);
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('GET /v1/models/:id mengembalikan satu model; model tak dikenal → 404', async () => {
  const h = stubHarness();
  const { server, url } = await startServer({ harness: h });
  try {
    const one = await fetch(`${url}/v1/models/${encodeURIComponent('river/deepseek-ai/DeepSeek-V4.1-Flash-1214')}`);
    assert.equal(one.status, 200);
    assert.equal((await one.json()).id, 'river/deepseek-ai/DeepSeek-V4.1-Flash-1214');
    const missing = await fetch(`${url}/v1/models/river%2Ftidak-ada`);
    assert.equal(missing.status, 404);
    assert.equal((await missing.json()).error.code, 'model_not_found');
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('unit: parseToolCalls, normalizeTools, normalizeToolChoice, truncateToTokens, trimMessages, usageFrom', () => {
  assert.equal(parseToolCalls('teks biasa'), null);
  assert.equal(parseToolCalls(''), null);
  const calls = parseToolCalls('```json\n{"tool_calls":[{"name":"cari","arguments":{"q":"a"}}]}\n```', ['cari']);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].function.name, 'cari');
  assert.equal(calls[0].function.arguments, '{"q":"a"}');
  assert.equal(parseToolCalls('{"tool_calls":[{"name":"lain"}]}', ['cari']), null, 'nama tak dikenal ditolak');
  assert.equal(parseToolCalls('{"name":"cari","arguments":{"q":1}}')[0].function.name, 'cari');
  assert.equal(parseToolCalls('{"function_call":{"name":"cari","arguments":"{}"}}')[0].function.name, 'cari');

  const tools = normalizeTools({ tools: [{ type: 'function', function: { name: 'a', parameters: { type: 'object' } } }, { type: 'function', name: 'b' }], functions: [{ name: 'c' }] });
  assert.deepEqual(tools.map((t) => t.name), ['a', 'b', 'c']);
  assert.equal(normalizeToolChoice({ tool_choice: 'any' }), 'required');
  assert.deepEqual(normalizeToolChoice({ tool_choice: { type: 'function', function: { name: 'a' } } }), { name: 'a' });
  assert.equal(normalizeToolChoice({}), null);

  const cut = truncateToTokens('abcdefghij', 1);
  assert.equal(cut.truncated, true);
  assert.equal(cut.text.length, 4);
  assert.equal(truncateToTokens('abc', 5).truncated, false);

  const history = [
    { role: 'system', content: 'S' },
    { role: 'user', content: 'a'.repeat(4000) },
    { role: 'assistant', content: 'b'.repeat(4000) },
    { role: 'user', content: 'terbaru' },
  ];
  const trimmed = trimMessages(history, 300);
  assert.equal(trimmed[0].role, 'system');
  assert.equal(trimmed[trimmed.length - 1].content, 'terbaru');
  assert.ok(trimmed.length <= 3);
  assert.equal(trimMessages(history, 0), history);

  const usage = usageFrom({ prompt: 'halo dunia', reply: 'hai', reasoning: 'mikir' });
  assert.equal(usage.prompt_tokens, 3);
  assert.equal(usage.completion_tokens, usageFrom({ prompt: '', reply: 'hai', reasoning: 'mikir' }).completion_tokens);
  assert.equal(usage.total_tokens, usage.prompt_tokens + usage.completion_tokens);
  assert.equal(usage.estimated, true);
  assert.equal(usage.completion_tokens_details.reasoning_tokens, 2);

  const map = new ThreadMap(tempMapFile('tm'));
  map.set('user:a', 't-1');
  assert.equal(map.get('user:a'), 't-1');
  map.remove('user:a');
  assert.equal(map.get('user:a'), null);
});
