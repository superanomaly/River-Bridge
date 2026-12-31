import { UsageError } from '../../errors.js';
import { needThread, parseFields, parseOpts } from '../args.js';
import { readStdinText, stringify } from '../io.js';

async function act(ctx) {
  const name = ctx.args[0];
  if (!name) throw new UsageError('pakai: rp act <nama> k=v k:=json ...');
  const result = await ctx.h.act(name, parseFields(ctx.args.slice(1)));
  ctx.show(result, (json) => (typeof json === 'string' ? json : stringify(json)));
}

async function workflow(ctx) {
  const o = parseOpts(ctx.args, { flags: [], values: ['thread'] });
  const op = o._[0];
  if (!op) throw new UsageError('pakai: rp workflow <operasi> [--thread T] k=v ...');
  const result = await ctx.h.workflow(op, parseFields(o._.slice(1)), { thread: o.thread });
  ctx.show(result, (json) => (typeof json === 'string' ? json : stringify(json)));
}

async function backend(ctx) {
  const method = ctx.args[0];
  if (!method) throw new UsageError('pakai: rp backend <metode> k=v ...');
  const result = await ctx.h.backend(method, parseFields(ctx.args.slice(1)));
  ctx.show(result, (json) => (typeof json === 'string' ? json : stringify(json)));
}

async function call(ctx) {
  const raw = ctx.args[0];
  if (!raw) throw new UsageError('pakai: rp call <json|->');
  const text = raw === '-' ? await readStdinText() : raw;
  let request;
  try {
    request = JSON.parse(text);
  } catch (error) {
    throw new UsageError(`call butuh JSON yang valid: ${error.message}`);
  }
  const result = await ctx.h.call(request);
  ctx.show(result, (json) => stringify(json));
}

async function raw(ctx) {
  if (!ctx.args.length) throw new UsageError('pakai: rp raw <args...>');
  const result = await ctx.client.cli(ctx.args, { json: false });
  if (result.stdout) ctx.stdout.write(result.stdout.endsWith('\n') ? result.stdout : `${result.stdout}\n`);
  if (result.stderr) ctx.stderr.write(result.stderr);
  ctx.exitCode = result.code;
}

async function exec(ctx) {
  const o = parseOpts(ctx.args, { flags: ['stdin'], values: ['host', 'timeout'] });
  if (!o._.length) throw new UsageError('pakai: rp exec [--host H] [--stdin] -- <perintah...>');
  const input = o.stdin ? await readStdinText() : undefined;
  const result = await ctx.h.exec({ host: o.host, stdin: o.stdin, timeoutSecs: o.timeout, command: o._, input });
  if (result.stdout) ctx.stdout.write(result.stdout);
  if (result.stderr) ctx.stderr.write(result.stderr);
  ctx.exitCode = result.code;
}

async function passthrough(ctx, result) {
  if (result.stdout) ctx.stdout.write(result.stdout);
  if (result.stderr) ctx.stderr.write(result.stderr);
  ctx.exitCode = result.code;
}

async function skill(ctx) {
  const o = parseOpts(ctx.args, { flags: ['memory'], values: [] });
  await passthrough(ctx, await ctx.h.skill({ memory: o.memory }));
}

async function setup(ctx) {
  const o = parseOpts(ctx.args, { flags: [], values: [] });
  await passthrough(ctx, await ctx.h.setup(needThread(o._[0], 'destination')));
}

export const lowLevelCommands = { act, workflow, backend, call, raw, exec, skill, setup };
