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

function makeHarness({ reply = 'A very long answer.', reasoning = 'Thinking first.', waitMs = 0, transcript = null } = {}) {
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

test('delta emitter: content is held only while it could still be a tool-call JSON', () => {
  const events = [];
  const emitter = createDeltaEmitter({ onDelta: (event) => events.push(event), guardToolCall: true });
  emitter.emit({ type: 'reasoning', text: 'think' });
  assert.equal(events.length, 1, 'reasoning is always sent immediately');
  emitter.emit({ type: 'content', text: '{' });
  emitter.emit({ type: 'content', text: '"tool_calls":[]}' });
  assert.equal(events.length, 1, 'JSON that might be a tool call is held');
  const plain = [];
  const emitter2 = createDeltaEmitter({ onDelta: (event) => plain.push(event), guardToolCall: true });
  emitter2.emit({ type: 'content', text: 'Hello' });
  emitter2.emit({ type: 'content', text: ' world' });
  assert.deepEqual(plain, [{ type: 'content', text: 'Hello' }, { type: 'content', text: ' world' }]);
  const capped = [];
  const emitter3 = createDeltaEmitter({ onDelta: (event) => capped.push(event.text), maxContentChars: 4 });
  emitter3.emit({ type: 'content', text: 'abcdefgh' });
  emitter3.emit({ type: 'content', text: 'ij' });
  assert.deepEqual(capped, ['abcd']);
  const heldAll = [];
  const emitter4 = createDeltaEmitter({ onDelta: (event) => heldAll.push(event), holdAlways: true });
  emitter4.emit({ type: 'content', text: 'plain text' });
  assert.equal(heldAll.length, 0, 'holdAlways never releases content immediately');
});

test('transcript poller: sends incremental deltas for reasoning then assistant', async () => {
  const scripts = [
    [],
    [{ id: 'rs_1', kind: 'reasoning', text: 'Think', at: '2999-01-01T00:00:00.000Z' }],
    [
      { id: 'rs_1', kind: 'reasoning', text: 'Think first', at: '2999-01-01T00:00:00.000Z' },
      { id: 'msg_1', kind: 'assistant', text: 'Hello', at: '2999-01-01T00:00:00.000Z' },
    ],
    [
      { id: 'rs_1', kind: 'reasoning', text: 'Think first', at: '2999-01-01T00:00:00.000Z' },
      { id: 'msg_1', kind: 'assistant', text: 'Hello world', at: '2999-01-01T00:00:00.000Z' },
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
  while (Date.now() < until && poller.snapshot().assistant !== 'Hello world') {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  await poller.stop();
  const reasoning = events.filter((event) => event.type === 'reasoning').map((event) => event.text).join('');
  const content = events.filter((event) => event.type === 'content').map((event) => event.text).join('');
  assert.equal(reasoning, 'Think first');
  assert.equal(content, 'Hello world');
  const snapshot = poller.snapshot();
  assert.equal(snapshot.reasoning, 'Think first');
  assert.equal(snapshot.assistant, 'Hello world');
  assert.ok(snapshot.polls >= 2);
});

test('chat completions stream: reasoning_content and content are sent incrementally from the transcript', async () => {
  const reply = 'A very long answer.';
  const reasoning = 'Thinking first.';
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
      body: JSON.stringify({ model: 'rp', stream: true, messages: [{ role: 'user', content: 'Write an answer' }] }),
    });
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /text\/event-stream/);
    const { events, done } = parseSse(await res.text());
    assert.equal(done, true);
    assert.equal(events[0].choices[0].delta.role, 'assistant');
    const reasoningChunks = events.filter((event) => event.choices?.[0]?.delta?.reasoning_content);
    const contentChunks = events.filter((event) => event.choices?.[0]?.delta?.content);
    assert.ok(reasoningChunks.length >= 1, 'at least one reasoning_content delta');
    assert.ok(contentChunks.length >= 2, `content deltas must be incremental (got ${contentChunks.length})`);
    assert.equal(reasoningChunks.map((event) => event.choices[0].delta.reasoning_content).join(''), reasoning);
    assert.equal(contentChunks.map((event) => event.choices[0].delta.content).join(''), reply);
    const finish = events.find((event) => event.choices?.[0]?.finish_reason);
    assert.equal(finish.choices[0].finish_reason, 'stop');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('chat completions non-stream: reasoning_content is included in the message', async () => {
  const harness = makeHarness({ reply: 'Four', reasoning: 'Two plus two' });
  const { server, url } = await startServer({ harness });
  try {
    const res = await fetch(`${url}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'rp', messages: [{ role: 'user', content: 'What is 2+2?' }] }),
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.choices[0].message.content, 'Four');
    assert.equal(body.choices[0].message.reasoning_content, 'Two plus two');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('chat completions stream with tools: tool-call JSON is not sent as content', async () => {
  const reply = JSON.stringify({ tool_calls: [{ name: 'search', arguments: { q: 'news' } }] });
  const harness = makeHarness({ reply, reasoning: 'Tool needed', waitMs: 40 });
  const { server, url } = await startServer({ harness, config: { gatewayStreamPollMs: 10 } });
  try {
    const res = await fetch(`${url}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: 'rp',
        stream: true,
        tools: [{ type: 'function', function: { name: 'search', parameters: { type: 'object' } } }],
        messages: [{ role: 'user', content: 'Search news' }],
      }),
    });
    const { events, done } = parseSse(await res.text());
    assert.equal(done, true);
    assert.equal(events.filter((event) => event.choices?.[0]?.delta?.content).length, 0);
    const toolDelta = events.find((event) => event.choices?.[0]?.delta?.tool_calls);
    assert.equal(toolDelta.choices[0].delta.tool_calls[0].function.name, 'search');
    const finish = events.find((event) => event.choices?.[0]?.finish_reason);
    assert.equal(finish.choices[0].finish_reason, 'tool_calls');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('gatewayStreamPollMs=0: no live deltas, reasoning is still sent once before content', async () => {
  const harness = makeHarness({ reply: 'Send once', reasoning: 'Think briefly' });
  const { server, url } = await startServer({ harness, config: { gatewayStreamPollMs: 0 } });
  try {
    const res = await fetch(`${url}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'rp', stream: true, messages: [{ role: 'user', content: 'x' }] }),
    });
    const { events } = parseSse(await res.text());
    assert.equal(events[0].choices[0].delta.role, 'assistant');
    assert.equal(events[1].choices[0].delta.reasoning_content, 'Think briefly');
    assert.equal(events[2].choices[0].delta.content, 'Send once');
    assert.equal(events[3].choices[0].finish_reason, 'stop');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('responses: reasoning item is in the payload and streaming events include reasoning + text', async () => {
  const harness = makeHarness({ reply: 'Final answer text', reasoning: 'Long consideration', waitMs: 40 });
  const { server, url } = await startServer({ harness, config: { gatewayStreamPollMs: 10 } });
  try {
    const plain = await fetch(`${url}/v1/responses`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'rp', input: 'hello' }),
    });
    const payload = await plain.json();
    assert.equal(payload.output[0].type, 'reasoning');
    assert.equal(payload.output[0].summary[0].text, 'Long consideration');
    assert.equal(payload.output[1].type, 'message');
    assert.equal(payload.output_text, 'Final answer text');

    const stream = await fetch(`${url}/v1/responses`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'rp', input: 'hello', stream: true }),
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
