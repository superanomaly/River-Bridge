import process from 'node:process';
import { RiverPilot } from '../client.js';
import { Harness } from '../harness.js';
import { createInk, toAscii, preferAscii } from '../format.js';
import { makeOptions } from './args.js';
import { colorEnabled, CONTENT_COMMANDS } from './io.js';

export function createCliContext({ argv = process.argv.slice(2), env = process.env, stdout = process.stdout, stderr = process.stderr, platform = process.platform } = {}) {
  const { opts, rest } = makeOptions(argv);
  const command = rest[0] ?? '';
  const args = rest.slice(1);
  const ascii = !opts.json && command !== 'raw' && !CONTENT_COMMANDS.has(command) && preferAscii(env, platform);

  let runtime = null;
  function runtimeOf() {
    if (runtime) return runtime;
    const client = new RiverPilot({ exe: opts.exe, configFile: opts.config, env });
    runtime = {
      client,
      config: client.config,
      ink: createInk(colorEnabled(opts, client.config, { env, isTTY: Boolean(stdout.isTTY) })),
      h: new Harness(client),
      now: new Date(),
    };
    return runtime;
  }

  const ctx = {
    argv,
    env,
    platform,
    stdout,
    stderr,
    opts,
    command,
    args,
    exitCode: 0,
    out(text = '') {
      const line = String(text);
      stdout.write(`${ascii ? toAscii(line) : line}\n`);
    },
    err(text = '') {
      stderr.write(`${text}\n`);
    },
    show(result, render) {
      const jsonMode = opts.json;
      if (jsonMode) {
        if (result.stdout) stdout.write(result.stdout.endsWith('\n') ? result.stdout : `${result.stdout}\n`);
        if (result.stderr) stderr.write(result.stderr);
        ctx.exitCode = result.code;
        return;
      }
      if (result.json !== null && result.json !== undefined && result.ok) {
        const text = render ? render(result.json) : null;
        if (text !== null && text !== undefined && text !== '') ctx.out(text);
        else if (result.stdout) stdout.write(result.stdout);
        ctx.exitCode = result.code;
        return;
      }
      if (result.stdout) stdout.write(result.stdout.endsWith('\n') ? result.stdout : `${result.stdout}\n`);
      if (result.stderr) stderr.write(result.stderr.endsWith('\n') ? result.stderr : `${result.stderr}\n`);
      ctx.exitCode = result.code;
    },
  };

  for (const key of ['client', 'config', 'ink', 'h', 'now']) {
    Object.defineProperty(ctx, key, { enumerable: true, get: () => runtimeOf()[key] });
  }
  return ctx;
}
