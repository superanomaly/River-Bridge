import test from 'node:test';
import assert from 'node:assert/strict';

import { RiverPilot, EXIT } from '../src/client.js';
import { Harness, HARNESS_MAP } from '../src/harness.js';
import { loadConfig, DEFAULT_CONFIG, findExe } from '../src/config.js';
import * as fmt from '../src/format.js';

function makeHarness(stdout = '{}', { code = 0, stderr = '' } = {}) {
  const calls = [];
  const runner = async (exe, args, opts) => {
    calls.push({ exe, args, opts });
    return { code, stdout, stderr, timedOut: false };
  };
  const client = new RiverPilot({ exe: '/fake/river-pilot', config: { ...DEFAULT_CONFIG }, runner });
  const harness = new Harness(client);
  return { harness, client, calls, lastArgs: () => calls[calls.length - 1].args };
}

test('client memakai exe yang diberikan dan menambahkan --json', async () => {
  const { harness, calls } = makeHarness('[]');
  await harness.threadList({});
  assert.equal(calls[0].exe, '/fake/river-pilot');
  assert.deepEqual(calls[0].args, ['cli', 'thread', 'list', '--json']);
});

test('threadList meneruskan filter sebagai flag', async () => {
  const { harness, lastArgs } = makeHarness('[]');
  await harness.threadList({ warp: 'Staff', status: 'running', placement: 'active', unread: true, needsHuman: true });
  assert.deepEqual(lastArgs(), [
    'cli', 'thread', 'list', '--warp', 'Staff', '--placement', 'active', '--status', 'running', '--unread', '--needs-human', '--json',
  ]);
});

test('create meneruskan model, effort, worktree, branch, key, wait; prompt lewat stdin (T-2)', async () => {
  const { harness, calls, lastArgs } = makeHarness('{}');
  await harness.create('kerjakan X', { model: 'river/m', effort: 'high', worktree: true, branch: 'feat/x', key: 'k1', wait: true, timeoutSecs: 120, title: 'T' });
  assert.deepEqual(lastArgs(), [
    'cli', 'thread', 'new', '-', '--title', 'T', '--model', 'river/m', '--effort', 'high', '--worktree', '--branch', 'feat/x', '--key', 'k1', '--wait', '--timeout', '120', '--json',
  ]);
  assert.equal(calls[calls.length - 1].opts.input, 'kerjakan X', 'prompt dikirim lewat stdin, bukan argv');
});

test('send dengan steer, key, dan wait; prompt lewat stdin (T-2)', async () => {
  const { harness, calls, lastArgs } = makeHarness('{}');
  await harness.send('abc', 'halo', { steer: true, key: 'k', wait: true, timeoutSecs: 30 });
  assert.deepEqual(lastArgs(), ['cli', 'thread', 'send', 'abc', '-', '--steer', '--key', 'k', '--wait', '--timeout', '30', '--json']);
  assert.equal(calls[calls.length - 1].opts.input, 'halo');
});

test('wait meneruskan timeout', async () => {
  const { harness, lastArgs } = makeHarness('{}');
  await harness.wait('abc', 'req1', { timeoutSecs: 45 });
  assert.deepEqual(lastArgs(), ['cli', 'thread', 'wait', 'abc', 'req1', '--timeout', '45', '--json']);
});

test('setModel dengan effort saja mengambil model saat ini lewat thread show', async () => {
  const calls = [];
  const runner = async (exe, args) => {
    calls.push(args);
    if (args.includes('show')) {
      return { code: 0, stdout: JSON.stringify({ thread: { id: 'abc', model: 'river/m', effort: 'low' }, messages: [] }), stderr: '', timedOut: false };
    }
    return { code: 0, stdout: '{}', stderr: '', timedOut: false };
  };
  const client = new RiverPilot({ exe: '/fake/river-pilot', config: { ...DEFAULT_CONFIG }, runner });
  const harness = new Harness(client);
  const res = await harness.setModel('abc', { effort: 'max' });
  assert.equal(res.ok, true);
  assert.deepEqual(calls[0], ['cli', 'thread', 'show', 'abc', '--messages', '0', '--json']);
  assert.deepEqual(calls[1], ['cli', 'act', 'set_model', 'id=abc', 'model=river/m', 'effort=max', '--json']);
});

test('setModel memakai act set_model dengan effort', async () => {
  const { harness, lastArgs } = makeHarness('{}');
  await harness.setModel('abc', { model: 'river/kimi', effort: 'max' });
  assert.deepEqual(lastArgs(), ['cli', 'act', 'set_model', 'id=abc', 'model=river/kimi', 'effort=max', '--json']);
});

test('approveRequest memakai act approve dengan allow boolean JSON', async () => {
  const { harness, lastArgs } = makeHarness('{}');
  await harness.approveRequest('abc', { request: 'req9', allow: false });
  assert.deepEqual(lastArgs(), ['cli', 'act', 'approve', 'id=abc', 'allow:=false', 'request=req9', '--json']);
});

test('cancelTool dan killThread dengan withTools', async () => {
  const { harness, lastArgs } = makeHarness('{}');
  await harness.cancelTool('abc', 'call1');
  assert.deepEqual(lastArgs(), ['cli', 'act', 'cancel_tool', 'id=abc', 'call=call1', '--json']);
  await harness.killThread('abc', { withTools: true });
  assert.deepEqual(lastArgs(), ['cli', 'act', 'kill_thread_and_tools', 'id=abc', '--json']);
  await harness.killThread('abc');
  assert.deepEqual(lastArgs(), ['cli', 'act', 'kill_thread', 'id=abc', '--json']);
});

test('approveRequest tanpa request mengambil id dari waiting <thread>', async () => {
  const calls = [];
  const runner = async (exe, args) => {
    calls.push(args);
    if (args.includes('waiting')) {
      return { code: 0, stdout: JSON.stringify({ question: null, approval: { id: 'apr1' }, threads: ['t1'], requests: [] }), stderr: '', timedOut: false };
    }
    return { code: 0, stdout: JSON.stringify({ done: 'Approved' }), stderr: '', timedOut: false };
  };
  const h = new Harness(new RiverPilot({ exe: '/fake/river-pilot', config: { ...DEFAULT_CONFIG }, runner }));
  await h.approveRequest('t1', { allow: true });
  assert.deepEqual(calls[0], ['cli', 'backend', 'waiting', 'threadId=t1', '--json']);
  assert.deepEqual(calls[1], ['cli', 'act', 'approve', 'id=t1', 'allow:=true', 'request=apr1', '--json']);

  // tanpa permintaan tertunda → kode 64 dengan pesan jelas, act approve tidak dipanggil
  let actCalls = 0;
  const runner2 = async (exe, args) => {
    if (args[1] === 'act') actCalls += 1;
    return { code: 0, stdout: JSON.stringify({ question: null, approval: null, requests: [] }), stderr: '', timedOut: false };
  };
  const h2 = new Harness(new RiverPilot({ exe: '/fake/river-pilot', config: { ...DEFAULT_CONFIG }, runner: runner2 }));
  const res = await h2.approveRequest('t1');
  assert.equal(res.code, EXIT.USAGE);
  assert.match(res.stderr, /tidak ada permintaan tool call tertunda/);
  assert.equal(actCalls, 0);
});

test('answer dengan pilihan, teks, atau answers JSON', async () => {
  const { harness, lastArgs } = makeHarness('{}');
  await harness.answer('abc', { question: 'q1', text: 'ya', choose: ['Adopt', 'Lanjut'] });
  assert.deepEqual(lastArgs(), ['cli', 'answer', 'abc', '--question', 'q1', '--text', 'ya', '--choose', 'Adopt', '--choose', 'Lanjut', '--json']);
  await harness.answer('abc', { answers: { q1: { selected: ['Adopt'], text: '' } } });
  assert.equal(lastArgs()[3], '--answers');
  assert.ok(lastArgs()[4].startsWith('{"q1"'));
});

test('approvePending dengan deny', async () => {
  const { harness, lastArgs } = makeHarness('{}');
  await harness.approvePending('abc', { approval: 'a1', deny: true });
  assert.deepEqual(lastArgs(), ['cli', 'approve', 'abc', '--approval', 'a1', '--deny', '--json']);
});

test('chiefSay menambahkan --wait dan timeout', async () => {
  const { harness, lastArgs } = makeHarness('{}');
  await harness.chiefSay('halo', { wait: true, timeoutSecs: 90 });
  assert.deepEqual(lastArgs(), ['cli', 'chief', 'halo', '--wait', '--timeout', '90', '--json']);
  await harness.chiefSay('halo', { wait: false });
  assert.deepEqual(lastArgs(), ['cli', 'chief', 'halo', '--json']);
});

test('readThread view transcript memakai call via stdin JSON', async () => {
  const { harness, calls } = makeHarness('{}');
  await harness.readThread({ id: 'abc', view: 'transcript', before: 42 });
  const args = calls[0].args;
  assert.deepEqual(args.slice(0, 3), ['cli', 'call', '-']);
  assert.ok(args.includes('--json'));
  assert.deepEqual(JSON.parse(calls[0].opts.input), { request: 'transcript_page', threadId: 'abc', before: 42 });
});

test('readThread view state memakai backend state; records memakai thread show', async () => {
  const { harness, lastArgs } = makeHarness('{}');
  await harness.readThread({ id: 'abc', view: 'state' });
  assert.deepEqual(lastArgs(), ['cli', 'backend', 'state', '--json']);
  await harness.readThread({ id: 'abc', view: 'records', messages: 5 });
  assert.deepEqual(lastArgs(), ['cli', 'thread', 'show', 'abc', '--messages', '5', '--json']);
});

test('models, modelRoute, context, history, waiting memakai backend', async () => {
  const { harness, lastArgs } = makeHarness('{}');
  await harness.models();
  assert.deepEqual(lastArgs(), ['cli', 'backend', 'models', '--json']);
  await harness.modelRoute();
  assert.deepEqual(lastArgs(), ['cli', 'backend', 'model_route', '--json']);
  await harness.context('abc');
  assert.deepEqual(lastArgs(), ['cli', 'backend', 'context', 'threadId=abc', '--json']);
  await harness.history('abc');
  assert.deepEqual(lastArgs(), ['cli', 'backend', 'history', 'threadId=abc', '--json']);
  await harness.waiting('abc');
  assert.deepEqual(lastArgs(), ['cli', 'backend', 'waiting', 'threadId=abc', '--json']);
});

test('workflow meneruskan --thread dan fields', async () => {
  const { harness, lastArgs } = makeHarness('{}');
  await harness.workflow('plans', { limit: 3 }, { thread: 'abc' });
  assert.deepEqual(lastArgs(), ['cli', 'workflow', 'plans', '--thread', 'abc', 'limit:=3', '--json']);
});

test('board dengan limit', async () => {
  const { harness, lastArgs } = makeHarness('[]');
  await harness.board({ limit: 5 });
  assert.deepEqual(lastArgs(), ['cli', 'board', '--limit', '5', '--json']);
});

test('kode keluar CLI diteruskan apa adanya', async () => {
  for (const code of [0, 1, 2, 3, 64, 69, 70]) {
    const { harness } = makeHarness('{}', { code });
    const res = await harness.threadList({});
    assert.equal(res.code, code, `kode ${code}`);
    assert.equal(res.ok, code === 0);
  }
});

test('EXIT memuat kode yang sama dengan CLI', () => {
  assert.deepEqual(EXIT, { OK: 0, FAIL: 1, NEEDS_YOU: 2, STILL_RUNNING: 3, USAGE: 64, UNREACHABLE: 69, REFUSED: 70 });
});

test('tanpa exe: hasil 69 dan eksekutor tidak dipanggil', async () => {
  const client = new RiverPilot({ exe: null, config: { ...DEFAULT_CONFIG }, env: { PATH: '' }, platform: 'linux' });
  // findExe bisa saja menemukan /usr/bin/river-pilot di mesin nyata; paksa kosong
  client.exe = null;
  const res = await client.cli(['thread', 'list']);
  assert.equal(res.code, EXIT.UNREACHABLE);
  assert.match(res.stderr, /tidak ditemukan/);
});

test('config default dan pembacaan dari path sementara', () => {
  const tmp = process.env.TMPDIR || process.env.TEMP || '/tmp';
  const file = `${tmp}/rp_test_config_${Date.now()}.json`;
  const loaded = loadConfig({ RP_CONFIG: file }, process.platform);
  assert.equal(loaded.exists, false);
  assert.deepEqual(loaded.config, { ...DEFAULT_CONFIG });
});

test('findExe menghormati RP_EXE dan PATH non-Windows', () => {
  const tmp = process.env.TMPDIR || process.env.TEMP || '/tmp';
  const found = findExe({ config: { exe: '' }, env: { RP_EXE: process.execPath }, platform: 'linux' });
  assert.equal(found, process.execPath);
  const none = findExe({ config: { exe: '', timeoutSecs: 600 }, env: { PATH: '' }, platform: 'linux' });
  assert.equal(none, null);
});

test('config: gatewayApiKey tersimpan lewat setConfigValue dan terbaca loadConfig', async () => {
  const { setConfigValue } = await import('../src/config.js');
  const tmp = process.env.TMPDIR || process.env.TEMP || '/tmp';
  const file = `${tmp}/rp_key_cfg_${Date.now()}.json`;
  setConfigValue('gatewayApiKey', 'sk-rp-abc', { file });
  const loaded = loadConfig({}, process.platform, file);
  assert.equal(loaded.config.gatewayApiKey, 'sk-rp-abc');
  // RP_CONFIG_GATEWAY_API_KEY menimpa
  const fromEnv = loadConfig({ RP_CONFIG_GATEWAY_API_KEY: 'sk-rp-env' }, process.platform, file);
  assert.equal(fromEnv.config.gatewayApiKey, 'sk-rp-env');
});

test('format: waktu, durasi, clip, fieldArgs', () => {
  const now = new Date('2026-12-31T10:00:00Z');
  assert.equal(fmt.fmtRelative('2026-12-31T09:59:40Z', now), 'baru saja');
  assert.equal(fmt.fmtRelative('2026-12-31T09:50:00Z', now), '10 mnt lalu');
  assert.equal(fmt.fmtDuration(0), '0 dtk');
  assert.equal(fmt.fmtDuration(3660), '1 j 1 mnt');
  assert.equal(fmt.fmtDuration(90061), '1 hr 1 j 1 mnt');
  assert.equal(fmt.clip('abcdef', 4), 'abc…');
  assert.deepEqual(fmt.fieldArgs({ a: 'x', b: 2, c: true, d: { k: 1 } }), ['a=x', 'b:=2', 'c:=true', 'd:={"k":1}']);
  assert.equal(fmt.stripAnsi('\x1b[31mhi\x1b[0m'), 'hi');
});

test('HARNESS_MAP mencakup setiap metode publik Harness', () => {
  const methods = Object.getOwnPropertyNames(Harness.prototype).filter((n) => n !== 'constructor' && !n.startsWith('_'));
  for (const name of methods) {
    const found = HARNESS_MAP.some((row) => new RegExp(`harness\\.${name}\\b`).test(row[2]));
    assert.ok(found, `metode harness.${name} belum ada di HARNESS_MAP`);
  }
});

test('HARNESS_MAP hanya merujuk perintah rp yang benar-benar ada', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../bin/rp.js', import.meta.url), 'utf8');
  const commands = new Set();
  for (const row of HARNESS_MAP) {
    const m = /^rp ([a-z][a-z-]*)/.exec(row[1]);
    if (m) commands.add(m[1]);
  }
  for (const cmd of commands) {
    assert.ok(src.includes(`case '${cmd}':`), `perintah rp ${cmd} tidak ada di bin/rp.js`);
  }
});

test('format: toAscii dan preferAscii untuk konsol Windows lama', () => {
  assert.equal(fmt.toAscii('\u25CF jalan \u00B7 \u2014 selesai\u2026'), '* jalan - - selesai...');
  assert.equal(fmt.toAscii('aman'), 'aman');
  assert.equal(fmt.preferAscii({}, 'linux'), false);
  assert.equal(fmt.preferAscii({}, 'win32'), true);
  assert.equal(fmt.preferAscii({ WT_SESSION: '1' }, 'win32'), false);
  assert.equal(fmt.preferAscii({ RP_ASCII: '1', WT_SESSION: '1' }, 'win32'), true);
  assert.equal(fmt.preferAscii({ RP_ASCII: '0' }, 'win32'), false);
});

test('semua config & state rp berada di dalam folder kerja (.rp)', async () => {
  const { configPath, statePath, stateDir, PROJECT_ROOT } = await import('../src/config.js');
  const path = await import('node:path');
  assert.equal(stateDir({}), path.join(PROJECT_ROOT, '.rp'));
  assert.equal(configPath({}), path.join(PROJECT_ROOT, '.rp', 'config.json'));
  assert.equal(statePath('gateway-threads.json'), path.join(PROJECT_ROOT, '.rp', 'gateway-threads.json'));
  assert.equal(statePath('usage.jsonl'), path.join(PROJECT_ROOT, '.rp', 'usage.jsonl'));
  // tidak pernah keluar ke APPDATA / ~/.config
  for (const platform of ['win32', 'linux', 'darwin']) {
    assert.ok(configPath({}, platform).startsWith(PROJECT_ROOT), `configPath(${platform}) di luar folder kerja`);
  }
  assert.ok(!configPath({}, 'win32').toLowerCase().includes('appdata'));
  assert.ok(!configPath({}, 'linux').includes('.config'));
  // RP_CONFIG tetap bisa menimpa secara eksplisit
  assert.equal(configPath({ RP_CONFIG: path.join(PROJECT_ROOT, 'x.json') }), path.join(PROJECT_ROOT, 'x.json'));
});

test('setModel meneruskan contextWindow sebagai angka typed-JSON', async () => {
  const { harness, lastArgs } = makeHarness('{}');
  await harness.setModel('abc', { model: 'river/m', effort: 'medium', contextWindow: 200000 });
  assert.deepEqual(lastArgs(), ['cli', 'act', 'set_model', 'id=abc', 'model=river/m', 'effort=medium', 'contextWindow:=200000', '--json']);
});

test('DEFAULT_CONFIG memuat pengaturan gateway baru di folder kerja', () => {
  assert.equal(DEFAULT_CONFIG.gatewayThreadMode, 'per-request');
  assert.equal(DEFAULT_CONFIG.gatewayThreadPlacement, 'backlog');
  assert.equal(typeof DEFAULT_CONFIG.gatewayEffort, 'string');
  assert.equal(DEFAULT_CONFIG.gatewayContextWindow, 0);
  assert.equal(DEFAULT_CONFIG.gatewayMaxTokens, 0);
  assert.equal(DEFAULT_CONFIG.usageLog, true);
});
