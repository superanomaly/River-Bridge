import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { checkEffort, coerceConfigValue, makeOptions, needThread, parseFields, parseOpts } from '../src/cli/args.js';
import { createCliContext } from '../src/cli/context.js';
import { MAX_STDIN_BYTES, resolveMessage, stringify } from '../src/cli/io.js';
import { COMMANDS } from '../src/cli/registry.js';
import { UsageError } from '../src/errors.js';

test('parseOpts: flag, nilai, alias, nilai berulang, dan terminator --', () => {
  const o = parseOpts(['thread-1', '--flag', '--name', 'x', '-m', '3', '--tag', 'a', '--tag', 'b', '--', '--json', 'sisa'], {
    flags: ['flag'],
    values: ['name', 'messages', 'tag'],
    aliases: { m: 'messages' },
  });
  assert.deepEqual(o._, ['thread-1', '--json', 'sisa']);
  assert.equal(o.flag, true);
  assert.equal(o.name, 'x');
  assert.equal(o.messages, '3');
  assert.deepEqual(o.tag, ['a', 'b']);
  assert.equal(o.help, undefined);
  assert.equal(parseOpts(['-h'], {}).help, true);
  assert.deepEqual(parseOpts(['--x=1'], { values: ['x'] }).x, '1');
  assert.throws(() => parseOpts(['--unknown'], {}), UsageError);
  assert.throws(() => parseOpts(['--name'], { values: ['name'] }), UsageError);
  assert.throws(() => parseOpts(['-z'], { aliases: {} }), UsageError);
});

test('makeOptions: opsi global hanya dikenali sebelum -- dan --json milik perintah anak tidak dicuri', () => {
  const { opts, rest } = makeOptions(['--json', '--exe=./rp', 'exec', '--', 'echo', '--json', 'halo']);
  assert.equal(opts.json, true);
  assert.equal(opts.exe, './rp');
  assert.deepEqual(rest, ['exec', '--', 'echo', '--json', 'halo']);
  const colored = makeOptions(['--no-color', '--target', 'hostA', 'status']);
  assert.equal(colored.opts.color, false);
  assert.equal(colored.opts.target, 'hostA');
  assert.deepEqual(colored.rest, ['status']);
  assert.throws(() => makeOptions(['--exe']), UsageError);
});

test('parseFields dan coerceConfigValue', () => {
  assert.deepEqual(parseFields(['id=t1', 'count:=3', 'on:=true', 'flag', 'bad:={rusak']), {
    id: 't1',
    count: 3,
    on: true,
    flag: true,
    bad: '{rusak',
  });
  assert.equal(coerceConfigValue('true'), true);
  assert.equal(coerceConfigValue('false'), false);
  assert.equal(coerceConfigValue('null'), null);
  assert.equal(coerceConfigValue('42'), 42);
  assert.equal(coerceConfigValue('teks'), 'teks');
});

test('checkEffort, needThread, stringify', () => {
  assert.equal(checkEffort('HIGH'), 'high');
  assert.equal(checkEffort(''), undefined);
  assert.throws(() => checkEffort('bogus'), UsageError);
  assert.equal(needThread('abc'), 'abc');
  assert.throws(() => needThread(''), UsageError);
  assert.equal(stringify('teks'), 'teks');
  assert.equal(stringify({ a: 1 }), '{"a":1}');
  assert.equal(stringify(null), '');
});

test('resolveMessage: @file, campuran posisional, dan berkas hilang', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rp-cli-'));
  const file = path.join(dir, 'pesan.txt');
  fs.writeFileSync(file, 'halo dari berkas', 'utf8');
  assert.equal(await resolveMessage([`@${file}`]), 'halo dari berkas');
  assert.equal(await resolveMessage(['halo', 'dunia']), 'halo dunia');
  await assert.rejects(() => resolveMessage(['@tidak-ada.txt']), UsageError);
  assert.equal(typeof MAX_STDIN_BYTES, 'number');
});

test('registry CLI lengkap dan alias menunjuk handler yang sama', () => {
  for (const name of ['say', 'threads', 'show', 'new', 'send', 'serve', 'gateway', 'key', 'usage', 'doctor', 'config', 'api', 'exec', 'raw', 'act']) {
    assert.equal(typeof COMMANDS[name], 'function', `perintah ${name}`);
  }
  assert.equal(COMMANDS.gateway, COMMANDS.serve);
  assert.equal(COMMANDS.ls, COMMANDS.threads);
  assert.equal(COMMANDS.list, COMMANDS.threads);
  assert.equal(COMMANDS.chief, COMMANDS.last);
  assert.ok(Object.keys(COMMANDS).length >= 50);
});

test('createCliContext: parsing argumen, keluaran, dan show() mode JSON', () => {
  const chunks = [];
  const stdout = { write: (text) => chunks.push(text), isTTY: false };
  const ctx = createCliContext({ argv: ['--json', 'threads', '--warp', 'Staff'], stdout, stderr: { write: () => {} }, env: {}, platform: 'linux' });
  assert.equal(ctx.command, 'threads');
  assert.deepEqual(ctx.args, ['--warp', 'Staff']);
  assert.equal(ctx.opts.json, true);
  ctx.out('baris');
  assert.equal(chunks.join(''), 'baris\n');
  chunks.length = 0;
  ctx.show({ code: 0, ok: true, json: { thread: { id: 't1' } }, stdout: '{"thread":{"id":"t1"}}', stderr: '' }, () => 'tidak dipakai');
  assert.equal(chunks.join(''), '{"thread":{"id":"t1"}}\n');
  assert.equal(ctx.exitCode, 0);
  ctx.show({ code: 3, ok: false, json: null, stdout: '', stderr: 'masih jalan\n' }, null);
  assert.equal(ctx.exitCode, 3);
});
