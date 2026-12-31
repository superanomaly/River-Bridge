import path from 'node:path';
import process from 'node:process';
import { HARNESS_MAP } from '../../harness.js';
import { SECRET_KEYS, configPath, loadConfig, maskSecret, readRiverConfigSummary, saveDefaultConfig, setConfigValue, statePath, unsetConfigValue } from '../../config.js';
import { EXIT, UsageError } from '../../errors.js';
import { UsageLog } from '../../gateway.js';
import * as views from '../../views.js';
import { coerceConfigValue, parseOpts } from '../args.js';
import { runDoctor } from '../doctor.js';

const DEFAULT_USAGE_ROWS = 15;

function renderUsageSummary(ctx, log, summary, rows, limit) {
  ctx.out(ctx.ink.paint('Ringkasan pemakaian token gateway (perkiraan ±4 karakter/token)', 'bold'));
  ctx.out(`  file       ${log.file}`);
  ctx.out(`  permintaan ${summary.requests}`);
  ctx.out(`  input      ${summary.prompt_tokens} token   (cache: ${summary.cached_tokens})`);
  ctx.out(`  output     ${summary.completion_tokens} token   (reasoning: ${summary.reasoning_tokens})`);
  ctx.out(`  total      ${summary.total_tokens} token`);
  ctx.out(`  rentang    ${summary.since ?? '-'}  →  ${summary.until ?? '-'}`);

  const tableRows = [['MODEL', 'REQ', 'INPUT', 'OUTPUT', 'TOTAL']];
  for (const [name, value] of Object.entries(summary.by_model)) {
    tableRows.push([name, String(value.requests), String(value.prompt_tokens), String(value.completion_tokens), String(value.total_tokens)]);
  }
  ctx.out('');
  ctx.out(views.table(tableRows, { ink: ctx.ink }));

  if (Object.keys(summary.by_user).length) {
    const userRows = [['USER', 'REQ', 'TOTAL']];
    for (const [name, value] of Object.entries(summary.by_user)) userRows.push([name, String(value.requests), String(value.total_tokens)]);
    ctx.out('');
    ctx.out(views.table(userRows, { ink: ctx.ink }));
  }

  const recent = rows.slice(-limit);
  ctx.out('');
  ctx.out(ctx.ink.paint(`Recent entries (${recent.length} of ${rows.length})`, 'bold'));
  for (const row of recent) {
    const who = row.user ? ` user=${row.user}` : '';
    ctx.out(`  ${row.at}  ${row.model}  ${row.prompt_tokens}+${row.completion_tokens}=${row.total_tokens} tok  ${row.outcome}${who}  thread=${String(row.thread_id ?? '').slice(0, 8)}`);
  }
}

async function usage(ctx) {
  const o = parseOpts(ctx.args, { flags: [], values: ['limit'] });
  const log = new UsageLog(statePath('usage.jsonl', ctx.env));
  const rows = log.entries();
  const summary = log.summary(rows);
  if (ctx.opts.json || o.json) {
    ctx.out(JSON.stringify({ file: log.file, summary, entries: rows }, null, 2));
    return;
  }
  if (!rows.length) {
    ctx.out('No usage log yet. Run `rp serve` then send a request to the gateway.');
    ctx.out(ctx.ink.paint(`file: ${log.file}`, 'gray'));
    return;
  }
  renderUsageSummary(ctx, log, summary, rows, Number(o.limit) > 0 ? Number(o.limit) : DEFAULT_USAGE_ROWS);
}

async function doctor(ctx) {
  const report = await runDoctor(ctx.client, ctx.h);
  if (ctx.opts.json) ctx.out(JSON.stringify(report, null, 2));
  else ctx.out(views.renderDoctor(report, { ink: ctx.ink }));
  ctx.exitCode = report.lines.every((line) => line.ok || line.warn) ? EXIT.OK : EXIT.FAIL;
}

function configPathCommand(ctx) {
  ctx.out(configPath());
}

function configInit(ctx, args) {
  const result = saveDefaultConfig({ force: args.includes('--force') });
  ctx.out(result.written ? `✓ written: ${result.path}` : `already exists: ${result.path} (use --force to overwrite)`);
}

function configShow(ctx, args) {
  const reveal = args.includes('--reveal');
  const loaded = loadConfig(process.env, process.platform, ctx.opts.config ? path.resolve(ctx.opts.config) : null);
  for (const warning of loaded.warnings ?? []) ctx.err(`rp: config warning: ${warning}`);
  const shown = { ...loaded.config };
  for (const key of SECRET_KEYS) {
    if (shown[key]) shown[key] = maskSecret(shown[key], { reveal });
  }
  ctx.out(loaded.path);
  ctx.out(JSON.stringify(shown, null, 2));
  if (!reveal && SECRET_KEYS.some((key) => loaded.config[key])) ctx.out(ctx.ink.paint('(secrets masked; use `rp config show --reveal` to see them in full)', 'gray'));
  const summary = readRiverConfigSummary();
  if (!summary) return;
  ctx.out('');
  ctx.out(`config River Pilot (ringkasan, read-only): ${summary.path}`);
  if (summary.signIns.length) ctx.out(`  sign in: ${summary.signIns.join(', ')}`);
}

function configSet(ctx, args) {
  const key = args[1];
  if (!key) throw new UsageError('usage: rp config set <key> <value>');
  const file = setConfigValue(key, coerceConfigValue(args[2] ?? ''), { file: ctx.opts.config });
  ctx.out(`saved: ${key} → ${file}`);
}

function configUnset(ctx, args) {
  const key = args[1];
  if (!key) throw new UsageError('usage: rp config unset <key>');
  const file = unsetConfigValue(key, { file: ctx.opts.config });
  ctx.out(`removed: ${key} → ${file}`);
}

async function config(ctx) {
  const sub = ctx.args[0] ?? 'show';
  if (sub === 'path') return configPathCommand(ctx);
  if (sub === 'init') return configInit(ctx, ctx.args);
  if (sub === 'show') return configShow(ctx, ctx.args);
  if (sub === 'set') return configSet(ctx, ctx.args);
  if (sub === 'unset') return configUnset(ctx, ctx.args);
  throw new UsageError('usage: rp config [show|path|init|set|unset]');
}

async function api(ctx) {
  const rows = [['TOOL HARNESS', 'rp COMMAND', 'API METHOD']];
  for (const [tool, command, method] of HARNESS_MAP) rows.push([tool, command, method]);
  ctx.out(ctx.ink.paint('Mapping: harness tool → rp command → API method', 'bold'));
  ctx.out('');
  ctx.out(views.table(rows, { ink: ctx.ink }));
  ctx.out('');
  ctx.out('API example:');
  ctx.out('  import { open } from "river-cli-api";');
  ctx.out('  const { rp, harness } = open();');
  ctx.out('  const state = await harness.state();');
  ctx.out('  const t = await harness.threadList({ warp: "Staff" });');
  ctx.out('  const models = await harness.models();');
}

export const utilityCommands = { usage, doctor, config, api };
