import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createGatewayServer } from '../src/gateway.js';
import { createDeltaEmitter } from '../src/gateway/delta-stream.js';
import { createTranscriptPoller } from '../src/gateway/stream-poller.js';

function tempFile(name) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rp-stream-'));
  return path.join(dir, name);
}

function makeHarness({ reply = 'Jawaban panjang sekali.', reasoning = 'Menimbang dulu.', waitMs = 0, transcript = null } = {}) {
  const t0 = Date.now();
  const harness = {
    async threadList() {
      return { ok: true, code: 0, json: [] };
    },
    async models() {
      return { ok: true, code: 0, json: { models: [{ id: 'river/deepseek-ai/DeepSeek-V4.1-Flash-1214', provider: 'river', api: 'responses', efforts: ['low', 'high', 'max'] }] } };
    },
    async create() {
      return { ok: true, code: 0, json: { threadId: 'thread-1', requestId: 'req-1' } };
    },
    async send(thread) {
      return { ok: true, code: 0, json: { threadId: thread, requestId: 'req-2' } };
    },
    async wait(thread, request) {
      if (waitMs > 0) await new Promise((resolve) => setTimeout(resolve, waitMs));
      return { ok: true, code: 0, json: { outcome: 'replied', reply, threadId: thread, requestId: request } };
    },
    async setModel(thread, patch) {
      return { ok: true, code: 0, json: { id: thread, ...patch } };
    },
    async act() {
      return { ok: true, code: 0, json: {} };
    },
    async transcript(thread) {
      if (transcript) return transcript(thread, { elapsed: Date.now() - t0 });
      const items = [];
      const at = '2999-01-01T00:00:00.000Z';
      if (reasoning) items.push({ id: 'rs_1', threadId: thread, kind: 'reasoning', text: reasoning, state: 'complete', at });
      if (reply) items.push({ id: 'msg_1', threadId: thread, kind: 'assistant', text: reply, state: 'complete', at });
      return { ok: true, code: 0, json: { items } };
    },
  };
  return harness;
}

async function startServer({ harness, config = {} }) {
  const server = createGatewayServer({
    harness,
    allowNoAuth: true,
    config: { gatewayThread: 'OpenAI Gateway', gatewayRateLimitPerMin: 0, ...config },
    threadMapFile: tempFile('threads.json'),
    usageLogFile: tempFile('usage.jsonl'),
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const close = server.close.bind(server);
  server.close = (cb) => {
    server.closeAllConnections?.();
    return close(cb);
  };
  return { server, url: `http://127.0.0.1:${server.address().port}` };
}

function parseSse(text) {
  const lines = text.split('\n\n').filter(Boolean);
  const events = [];
  let done = false;
  for (const block of lines) {
    const line = block.trim();
    if (line === 'data: [DONE]') {
      done = true;
      continue;
    }
    const dataLine = line.split('\n').find((part) => part.startsWith('data: '));
    if (dataLine) events.push(JSON.parse(dataLine.slice(6)));
  }
  return { events, done };
}

test('delta emitter: konten ditahan hanya selama masih mungkin berupa tool-call JSON', () => {
  const events = [];
  const emitter = createDeltaEmitter({ onDelta: (event) => events.push(event), guardToolCall: true });
  emitter.emit({ type: 'reasoning', text: 'pikir' });
  assert.equal(events.length, 1, 'reasoning selalu langsung dikirim');
  emitter.emit({ type: 'content', text: '{' });
  emitter.emit({ type: 'content', text: '"tool_calls":[]}' });
  assert.equal(events.length, 1, 'JSON yang mungkin tool call ditahan');
  const plain = [];
  const emitter2 = createDeltaEmitter({ onDelta: (event) => plain.push(event), guardToolCall: true });
  emitter2.emit({ type: 'content', text: 'Halo' });
  emitter2.emit({ type: 'content', text: ' dunia' });
  assert.deepEqual(plain, [{ type: 'content', text: 'Halo' }, { type: 'content', text: ' dunia' }]);
  const capped = [];
  const emitter3 = createDeltaEmitter({ onDelta: (event) => capped.push(event.text), maxContentChars: 4 });
  emitter3.emit({ type: 'content', text: 'abcdefgh' });
  emitter3.emit({ type: 'content', text: 'ij' });
  assert.deepEqual(capped, ['abcd']);
  const heldAll = [];
  const emitter4 = createDeltaEmitter({ onDelta: (event) => heldAll.push(event), holdAlways: true });
  emitter4.emit({ type: 'content', text: 'teks biasa' });
  assert.equal(heldAll.length, 0, 'holdAlways tidak pernah melepas konten langsung');
});

test('transcript poller: mengirim delta bertambah untuk reasoning lalu assistant', async () => {
  const scripts = [
    [],
    [{ id: 'rs_1', kind: 'reasoning', text: 'Pikir', at: '2999-01-01T00:00:00.000Z' }],
    [
      { id: 'rs_1', kind: 'reasoning', text: 'Pikir dulu', at: '2999-01-01T00:00:00.000Z' },
      { id: 'msg_1', kind: 'assistant', text: 'Hal', at: '2999-01-01T00:00:00.000Z' },
    ],
    [
      { id: 'rs_1', kind: 'reasoning', text: 'Pikir dulu', at: '2999-01-01T00:00:00.000Z' },
      { id: 'msg_1', kind: 'assistant', text: 'Halo dunia', at: '2999-01-01T00:00:00.000Z' },
    ],
  ];
  let call = 0;
  const harness = {
    async transcript() {
      const items = scripts[Math.min(call, scripts.length - 1)];
      call += 1;
      return { ok: true, json: { items } };
    },
  };
  const events = [];
  const poller = createTranscriptPoller({ harness, threadId: 'thread-1', intervalMs: 5, onDelta: (event) => events.push(event) });
  poller.start();
  const until = Date.now() + 1000;
  while (Date.now() < until && poller.snapshot().assistant !== 'Halo dunia') {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  await poller.stop();
  const reasoning = events.filter((event) => event.type === 'reasoning').map((event) => event.text).join('');
  const content = events.filter((event) => event.type === 'content').map((event) => event.text).join('');
  assert.equal(reasoning, 'Pikir dulu');
  assert.equal(content, 'Halo dunia');
  const snapshot = poller.snapshot();
  assert.equal(snapshot.reasoning, 'Pikir dulu');
  assert.equal(snapshot.assistant, 'Halo dunia');
  assert.ok(snapshot.polls >= 2);
});

test('chat completions stream: reasoning_content dan content dikirim bertahap sesuai transkrip', async () => {
  const reply = 'Jawaban panjang sekali.';
  const reasoning = 'Menimbang dulu.';
  let firstPoll = 0;
  const harness = makeHarness({
    reply,
    reasoning,
    waitMs: 120,
    transcript: (thread) => {
      if (!firstPoll) firstPoll = Date.now();
      const progress = Math.min(1, (Date.now() - firstPoll) / 80);
      const at = '2999-01-01T00:00:00.000Z';
      return {
        ok: true,
        code: 0,
        json: {
          items: [
            { id: 'rs_1', threadId: thread, kind: 'reasoning', text: reasoning.slice(0, Math.ceil(reasoning.length * progress)), state: progress >= 1 ? 'complete' : 'running', at },
            { id: 'msg_1', threadId: thread, kind: 'assistant', text: reply.slice(0, Math.ceil(reply.length * progress)), state: progress >= 1 ? 'complete' : 'running', at },
          ],
        },
      };
    },
  });
  const { server, url } = await startServer({ harness, config: { gatewayStreamPollMs: 10 } });
  try {
    const res = await fetch(`${url}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'rp', stream: true, messages: [{ role: 'user', content: 'Tulis jawaban' }] }),
    });
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /text\/event-stream/);
    const { events, done } = parseSse(await res.text());
    assert.equal(done, true);
    assert.equal(events[0].choices[0].delta.role, 'assistant');
    const reasoningChunks = events.filter((event) => event.choices?.[0]?.delta?.reasoning_content);
    const contentChunks = events.filter((event) => event.choices?.[0]?.delta?.content);
    assert.ok(reasoningChunks.length >= 1, 'minimal satu delta reasoning_content');
    assert.ok(contentChunks.length >= 2, `delta konten harus bertahap (dapat ${contentChunks.length})`);
    assert.equal(reasoningChunks.map((event) => event.choices[0].delta.reasoning_content).join(''), reasoning);
    assert.equal(contentChunks.map((event) => event.choices[0].delta.content).join(''), reply);
    const finish = events.find((event) => event.choices?.[0]?.finish_reason);
    assert.equal(finish.choices[0].finish_reason, 'stop');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('chat completions non-stream: reasoning_content ikut di message', async () => {
  const harness = makeHarness({ reply: 'Empat', reasoning: 'Dua tambah dua' });
  const { server, url } = await startServer({ harness });
  try {
    const res = await fetch(`${url}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'rp', messages: [{ role: 'user', content: 'Berapa 2+2?' }] }),
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.choices[0].message.content, 'Empat');
    assert.equal(body.choices[0].message.reasoning_content, 'Dua tambah dua');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('chat completions stream dengan tools: JSON tool-call tidak dikirim sebagai konten', async () => {
  const reply = JSON.stringify({ tool_calls: [{ name: 'cari', arguments: { q: 'berita' } }] });
  const harness = makeHarness({ reply, reasoning: 'Perlu alat', waitMs: 40 });
  const { server, url } = await startServer({ harness, config: { gatewayStreamPollMs: 10 } });
  try {
    const res = await fetch(`${url}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: 'rp',
        stream: true,
        tools: [{ type: 'function', function: { name: 'cari', parameters: { type: 'object' } } }],
        messages: [{ role: 'user', content: 'Cari berita' }],
      }),
    });
    const { events, done } = parseSse(await res.text());
    assert.equal(done, true);
    assert.equal(events.filter((event) => event.choices?.[0]?.delta?.content).length, 0);
    const toolDelta = events.find((event) => event.choices?.[0]?.delta?.tool_calls);
    assert.equal(toolDelta.choices[0].delta.tool_calls[0].function.name, 'cari');
    const finish = events.find((event) => event.choices?.[0]?.finish_reason);
    assert.equal(finish.choices[0].finish_reason, 'tool_calls');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('gatewayStreamPollMs=0: tanpa delta langsung, reasoning tetap dikirim sekali sebelum konten', async () => {
  const harness = makeHarness({ reply: 'Sekali kirim', reasoning: 'Pikir singkat' });
  const { server, url } = await startServer({ harness, config: { gatewayStreamPollMs: 0 } });
  try {
    const res = await fetch(`${url}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'rp', stream: true, messages: [{ role: 'user', content: 'x' }] }),
    });
    const { events } = parseSse(await res.text());
    assert.equal(events[0].choices[0].delta.role, 'assistant');
    assert.equal(events[1].choices[0].delta.reasoning_content, 'Pikir singkat');
    assert.equal(events[2].choices[0].delta.content, 'Sekali kirim');
    assert.equal(events[3].choices[0].finish_reason, 'stop');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('responses: reasoning item ada di payload dan event streaming memuat reasoning + teks', async () => {
  const harness = makeHarness({ reply: 'Teks jawaban akhir', reasoning: 'Pertimbangan panjang', waitMs: 40 });
  const { server, url } = await startServer({ harness, config: { gatewayStreamPollMs: 10 } });
  try {
    const plain = await fetch(`${url}/v1/responses`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'rp', input: 'halo' }),
    });
    const payload = await plain.json();
    assert.equal(payload.output[0].type, 'reasoning');
    assert.equal(payload.output[0].summary[0].text, 'Pertimbangan panjang');
    assert.equal(payload.output[1].type, 'message');
    assert.equal(payload.output_text, 'Teks jawaban akhir');

    const stream = await fetch(`${url}/v1/responses`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'rp', input: 'halo', stream: true }),
    });
    const text = await stream.text();
    assert.match(text, /event: response.created/);
    assert.match(text, /event: response.reasoning_summary_text\.delta/);
    assert.match(text, /event: response.output_text\.delta/);
    assert.match(text, /event: response.completed/);
    assert.match(text, /"type":"reasoning"/);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
