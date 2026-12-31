#!/usr/bin/env node
import process from 'node:process';
import { createCliContext } from '../src/cli/context.js';
import { HELP } from '../src/cli/help.js';
import { COMMANDS } from '../src/cli/registry.js';
import { VERSION } from '../src/cli/version.js';
import { EXIT, UsageError } from '../src/errors.js';

const HELP_COMMANDS = new Set(['', 'help', '--help', '-h']);
const VERSION_COMMANDS = new Set(['--version', '-v']);

async function main() {
  const ctx = createCliContext();
  if (HELP_COMMANDS.has(ctx.command)) {
    ctx.out(HELP);
    return EXIT.OK;
  }
  if (VERSION_COMMANDS.has(ctx.command)) {
    ctx.out(`rp ${VERSION}`);
    return EXIT.OK;
  }
  const handler = COMMANDS[ctx.command];
  if (!handler) throw new UsageError(`perintah tidak dikenal: ${ctx.command}`);
  await handler(ctx);
  return ctx.exitCode;
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error) => {
    if (error instanceof UsageError) {
      process.stderr.write(`rp: ${error.message}\n`);
      process.stderr.write('Jalankan `rp --help` untuk daftar perintah.\n');
      process.exitCode = EXIT.USAGE;
      return;
    }
    process.stderr.write(`rp: ${error?.message ?? error}\n`);
    process.exitCode = EXIT.FAIL;
  });
