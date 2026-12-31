import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createGatewayServer, mapEffort, effortFromThinking, resolveEffort, buildPrompt, contentText } from '../src/gateway.js';

function tempMapFile(name) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rp-gw-'));
  return path.join(dir, `${name}.json`);
}

function stubHarness({ threads = [], reply = 'Halo dari River Pilot', waitOutcome = null } = {}) {
  const calls = [];
  let idCounter = 0;
  const harness = {
    threads: threads.map((t) => ({ ...t })),
    calls,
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
      if (waitOutcome === 'timeout') return { ok: false, code: 3, json: null, stderr: '' };
      if (waitOutcome === 'needs') {
        return {
          ok: false,
          code: 2,
          json: { state: 'waiting', outcome: 'needs_you', reply: '', question: { id: 'q1', question: 'Pakai opsi A?' }, approval: null },
          stderr: '',
        };
      }
      return { ok: true, code: 0, json: { state: 'completed', outcome: 'replied', reply, threadId: thread, requestId: request } };
    },
  };
  return harness;
}

async function startServer(opts) {
  const server = createGatewayServer({ config: { gatewayThread: 'OpenAI Gateway' }, ...opts });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return { server, url: `http://127.0.0.1:${port}` };
}

async function post(url, body, headers = {}) {
  return fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
}

test('post /v1/chat/completions membentuk jawaban OpenAI dan menyimpan peta user', async () => {
  const mapFile = tempMapFile('map');
  const h = stubHarness();
  const { server, url } = await startServer({ harness: h, apiKey: 'secret', threadMapFile: mapFile });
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
    const createCall = h.calls.find((c) => c[0] === 'create');
    assert.equal(createCall[2].model, 'river/deepseek-ai/DeepSeek-V4.1-Flash-1214');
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

test('timeout thread → finish_reason length dan balasan kosong', async () => {
  const h = stubHarness({ waitOutcome: 'timeout' });
  const { server, url } = await startServer({ harness: h, threadMapFile: tempMapFile('timeout') });
  try {
    const res = await post(`${url}/v1/chat/completions`, { messages: [{ role: 'user', content: 'x' }] });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.choices[0].finish_reason, 'length');
    assert.equal(body.x_river_pilot.outcome, 'timeout');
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
  assert.equal(mapEffort('medium'), 'high');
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

test('effortFromThinking & resolveEffort: thinking/reasoning → low|high|max', () => {
  assert.equal(effortFromThinking(false), 'low');
  assert.equal(effortFromThinking(true), 'high');
  assert.equal(effortFromThinking({ type: 'disabled' }), 'low');
  assert.equal(effortFromThinking({ type: 'enabled' }), 'high');
  assert.equal(effortFromThinking({ type: 'enabled', budget_tokens: 1024 }), 'low');
  assert.equal(effortFromThinking({ budget_tokens: 4096 }), 'high');
  assert.equal(effortFromThinking({ budget_tokens: 20000 }), 'max');
  assert.equal(effortFromThinking({ enabled: false }), 'low');
  assert.equal(effortFromThinking({ effort: 'max' }), 'max');
  assert.equal(effortFromThinking(undefined), undefined);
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
