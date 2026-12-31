import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createGatewayServer } from '../src/gateway.js';
import { defaultContextWindowFor } from '../src/gateway/model-defaults.js';

const DEEPSEEK = 'river/deepseek-ai/DeepSeek-V4.1-Flash-1214';
const KIMI = 'river/moonshotai/Kimi-K3.1-Pro';
const OTHER_ACCOUNT_MODEL = 'asari/deepseek-v4.1-flash-1214-flex';
const UNKNOWN_MODEL = 'openai/gpt-4o-mini';

function tempFile(name) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rp-ctx-'));
  return path.join(dir, name);
}

function makeModels() {
  return [
    { id: DEEPSEEK, provider: 'river', api: 'responses', efforts: ['low', 'high', 'max'], owner: 'river' },
    { id: KIMI, provider: 'river', api: 'responses', efforts: ['low', 'high', 'max'], owner: 'moonshotai' },
    { id: OTHER_ACCOUNT_MODEL, provider: 'asari', api: 'responses', efforts: ['low', 'medium', 'high'], owner: 'deepseek-ai' },
    { id: UNKNOWN_MODEL, provider: 'river', api: 'responses', efforts: ['low', 'high'] },
  ];
}

function stubHarness({ models = makeModels(), defaultRoute = { provider: 'river', model: 'deepseek-ai/DeepSeek-V4.1-Flash-1214' } } = {}) {
  const calls = [];
  const state = { activeWaits: 0, maxConcurrentWaits: 0 };
  let idc = 0;
  const harness = {
    calls,
    state,
    async threadList() {
      calls.push(['threadList']);
      return { ok: true, code: 0, json: harness.threads };
    },
    threads: [],
    async models() {
      calls.push(['models']);
      if (harness.modelsError) return { ok: false, code: 1, json: null, stderr: 'models failed' };
      return { ok: true, code: 0, json: { models, providers: [...new Set(models.map((m) => m.provider))] } };
    },
    async modelRoute() {
      calls.push(['modelRoute']);
      if (harness.modelRouteError) return { ok: false, code: 1, json: null, stderr: 'route failed' };
      return { ok: true, code: 0, json: defaultRoute };
    },
    async create(prompt, opts) {
      calls.push(['create', prompt, opts]);
      idc += 1;
      const threadId = `thread-${idc}`;
      harness.threads.push({ id: threadId, title: opts?.title ?? 'x', status: 'running' });
      return { ok: true, code: 0, json: { threadId, requestId: `req-${idc}` } };
    },
    async send(thread, prompt, opts) {
      calls.push(['send', thread, prompt, opts]);
      idc += 1;
      return { ok: true, code: 0, json: { threadId: thread, requestId: `req-${idc}` } };
    },
    async wait(thread, request, opts) {
      calls.push(['wait', thread, request, opts]);
      state.activeWaits += 1;
      state.maxConcurrentWaits = Math.max(state.maxConcurrentWaits, state.activeWaits);
      await new Promise((resolve) => setTimeout(resolve, harness.waitMs ?? 0));
      state.activeWaits -= 1;
      return { ok: true, code: 0, json: { outcome: 'replied', reply: 'ok', threadId: thread, requestId: request } };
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

function postChat(url, body, headers = {}) {
  return fetch(`${url}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify({ messages: [{ role: 'user', content: 'hello' }], ...body }),
  });
}

test('defaultContextWindowFor: DeepSeek & Kimi 1M, other models 0', () => {
  assert.equal(defaultContextWindowFor(DEEPSEEK), 1_000_000);
  assert.equal(defaultContextWindowFor('river/moonshotai/Kimi-K3.1-Pro'), 1_000_000);
  assert.equal(defaultContextWindowFor('asari/deepseek-v4.1-flash-1214-flex'), 1_000_000);
  assert.equal(defaultContextWindowFor('openai/kimi-k2'), 1_000_000);
  assert.equal(defaultContextWindowFor('river/anthropic/claude-sonnet-4.5'), 0);
  assert.equal(defaultContextWindowFor(''), 0);
  assert.equal(defaultContextWindowFor(undefined), 0);
});

test('GET /v1/models: context_window 1M for DeepSeek & Kimi, null for unknown models', async () => {
  const harness = stubHarness();
  const { server, url } = await startServer({ harness });
  try {
    const res = await fetch(`${url}/v1/models`);
    assert.equal(res.status, 200);
    const body = await res.json();
    const byId = Object.fromEntries(body.data.map((entry) => [entry.id, entry]));
    assert.equal(byId[DEEPSEEK].context_window, 1_000_000);
    assert.equal(byId[KIMI].context_window, 1_000_000);
    assert.equal(byId[OTHER_ACCOUNT_MODEL].context_window, 1_000_000);
    assert.equal(byId[OTHER_ACCOUNT_MODEL].provider, 'asari');
    assert.equal(byId[DEEPSEEK].provider, 'river');
    assert.equal(byId[OTHER_ACCOUNT_MODEL].owned_by, 'deepseek-ai');
    assert.equal(byId[UNKNOWN_MODEL].context_window, null);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('GET /v1/models: context_window from River Pilot is used when present (not overwritten by default)', async () => {
  const models = makeModels().map((m) => (m.id === DEEPSEEK ? { ...m, contextWindow: 256000 } : m));
  const harness = stubHarness({ models });
  const { server, url } = await startServer({ harness });
  try {
    const body = await (await fetch(`${url}/v1/models`)).json();
    const entry = body.data.find((item) => item.id === DEEPSEEK);
    assert.equal(entry.context_window, 256000);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('new DeepSeek thread: 1M contextWindow is applied via set_model BEFORE wait', async () => {
  const harness = stubHarness();
  const { server, url } = await startServer({ harness });
  try {
    const res = await postChat(url, { model: DEEPSEEK, reasoning_effort: 'high' });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.x_river_pilot.context_window, 1_000_000);
    const createCall = harness.calls.find((c) => c[0] === 'create');
    assert.equal(createCall[2].model, DEEPSEEK);
    assert.equal(createCall[2].effort, 'high');
    const setIndex = harness.calls.findIndex((c) => c[0] === 'setModel');
    const waitIndex = harness.calls.findIndex((c) => c[0] === 'wait');
    assert.ok(setIndex >= 0, 'setModel is called');
    assert.ok(setIndex < waitIndex, 'contextWindow is applied before waiting for the reply');
    assert.deepEqual(harness.calls[setIndex][2], { contextWindow: 1_000_000 });
    const threadId = body.x_river_pilot.thread_id;
    assert.equal(server.threadState.get(threadId).contextWindow, 1_000_000);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('new Kimi thread: contextWindow 1M; other models (no default) do not call set_model', async () => {
  const harness = stubHarness();
  const { server, url } = await startServer({ harness });
  try {
    const kimi = await postChat(url, { model: KIMI, reasoning_effort: 'max' });
    assert.equal(kimi.status, 200);
    const body = await kimi.json();
    assert.equal(body.x_river_pilot.context_window, 1_000_000);
    assert.equal(harness.calls.find((c) => c[0] === 'create')[2].model, KIMI);
    assert.deepEqual(harness.calls.find((c) => c[0] === 'setModel')[2], { contextWindow: 1_000_000 });

    harness.calls.length = 0;
    const other = await postChat(url, { model: UNKNOWN_MODEL });
    assert.equal(other.status, 200);
    assert.equal(harness.calls.filter((c) => c[0] === 'setModel').length, 0);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('explicit context_window wins over the default; gatewayContextWindow wins over the model default', async () => {
  const harness = stubHarness();
  const { server, url } = await startServer({ harness, config: { gatewayContextWindow: 512000 } });
  try {
    const explicit = await postChat(url, { model: DEEPSEEK, context_window: 200000 });
    assert.equal(explicit.status, 200);
    assert.equal((await explicit.json()).x_river_pilot.context_window, 200000);
    assert.deepEqual(harness.calls.filter((c) => c[0] === 'setModel').at(-1)[2], { contextWindow: 200000 });

    const configWin = await postChat(url, { model: KIMI });
    assert.equal(configWin.status, 200);
    assert.equal((await configWin.json()).x_river_pilot.context_window, 512000);
    assert.deepEqual(harness.calls.filter((c) => c[0] === 'setModel').at(-1)[2], { contextWindow: 512000 });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('rp alias: default model is read from River Pilot (modelRoute) so the 1M default still applies', async () => {
  const harness = stubHarness();
  const { server, url } = await startServer({ harness });
  try {
    const res = await postChat(url, { model: 'rp' });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.x_river_pilot.context_window, 1_000_000);
    assert.equal(body.model, 'rp');
    assert.equal(harness.calls.find((c) => c[0] === 'create')[2].model, DEEPSEEK);
    assert.ok(harness.calls.some((c) => c[0] === 'modelRoute'), 'modelRoute is called once for the default');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('rp alias still works when modelRoute fails (fallback without contextWindow)', async () => {
  const harness = stubHarness();
  harness.modelRouteError = true;
  const { server, url } = await startServer({ harness });
  try {
    const res = await postChat(url, { model: 'rp' });
    assert.equal(res.status, 200);
    assert.equal(harness.calls.filter((c) => c[0] === 'setModel').length, 0);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('multi-account/provider: send to a model from another provider → create uses that id; move thread across providers → set_model model+contextWindow', async () => {
  const harness = stubHarness();
  const { server, url } = await startServer({ harness });
  try {
    const first = await postChat(url, { model: OTHER_ACCOUNT_MODEL, reasoning_effort: 'medium' });
    assert.equal(first.status, 200);
    const firstBody = await first.json();
    const threadId = firstBody.x_river_pilot.thread_id;
    const createCall = harness.calls.find((c) => c[0] === 'create');
    assert.equal(createCall[2].model, OTHER_ACCOUNT_MODEL);
    assert.equal(createCall[2].effort, 'medium', 'effort is mapped to the provider model list');
    assert.equal(firstBody.x_river_pilot.context_window, 1_000_000);

    harness.calls.length = 0;
    const switched = await postChat(url, { model: KIMI, reasoning_effort: 'max' }, { 'x-rp-thread': threadId });
    assert.equal(switched.status, 200);
    const patch = harness.calls.find((c) => c[0] === 'setModel')?.[2];
    assert.deepEqual(patch, { model: KIMI, effort: 'max', contextWindow: 1_000_000 });
    assert.ok(harness.calls.some((c) => c[0] === 'send' && c[1] === threadId), 'the same thread is reused');

    harness.calls.length = 0;
    const back = await postChat(url, { model: DEEPSEEK, reasoning_effort: 'high' }, { 'x-rp-thread': threadId });
    assert.equal(back.status, 200);
    assert.deepEqual(harness.calls.find((c) => c[0] === 'setModel')?.[2], { model: DEEPSEEK, effort: 'high', contextWindow: 1_000_000 });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('legacy state: a thread created without a mapped model can still be moved to an explicit model', async () => {
  const harness = stubHarness();
  harness.modelRouteError = true;
  const { server, url } = await startServer({ harness });
  try {
    const first = await postChat(url, { model: 'rp' });
    assert.equal(first.status, 200);
    const threadId = (await first.json()).x_river_pilot.thread_id;
    harness.modelRouteError = false;
    harness.calls.length = 0;
    const second = await postChat(url, { model: KIMI, reasoning_effort: 'low' }, { 'x-rp-thread': threadId });
    assert.equal(second.status, 200);
    const patch = harness.calls.find((c) => c[0] === 'setModel')?.[2];
    assert.deepEqual(patch, { model: KIMI, effort: 'low', contextWindow: 1_000_000 });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('model with no known family (contextWindow 0) does not call set_model even for a new thread', async () => {
  const harness = stubHarness();
  const { server, url } = await startServer({ harness, config: { gatewayContextWindow: 0 } });
  try {
    const res = await postChat(url, { model: UNKNOWN_MODEL });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.x_river_pilot.context_window, null);
    assert.equal(harness.calls.filter((c) => c[0] === 'setModel').length, 0);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
