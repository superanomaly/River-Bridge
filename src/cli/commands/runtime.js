import { readRiverConfigSummary, riverConfigPath } from '../../config.js';
import { EXIT, UsageError } from '../../errors.js';
import * as views from '../../views.js';
import { needThread, parseOpts } from '../args.js';
import { stringify } from '../io.js';

const DAEMON_TIMEOUT_SECS = 60;

function renderStatus({ daemon, threads, warps, models }, ink) {
  const lines = [];
  lines.push(daemon.json ? views.renderDaemonStatus(daemon.json, { ink }) : ink.paint('daemon tidak terjangkau', 'red'));
  if (Array.isArray(threads.json)) {
    const count = (status) => threads.json.filter((thread) => thread.status === status).length;
    const failed = count('failed');
    lines.push(`  thread    ${threads.json.length} total · ${count('running')} jalan · ${count('idle')} idle${failed ? ` · ${failed} gagal` : ''}`);
  }
  if (Array.isArray(warps.json) && warps.json.length) {
    lines.push(`  warp      ${warps.json.map((warp) => `${warp.name} (${warp.counts?.running ?? 0} jalan, ${warp.counts?.idle ?? 0} idle)`).join(' · ')}`);
  }
  const chief = threads.json?.find((thread) => thread.title === 'Chief of Staff');
  if (chief) lines.push(`  chief     ${chief.title} · ${chief.status} · ${String(chief.id).slice(0, 8)}`);
  if (Array.isArray(models.json?.models)) {
    const active = models.json.models.find((model) => model.id === chief?.model)?.id ?? chief?.model ?? '-';
    lines.push(`  model     ${models.json.models.length} tersedia · aktif ${active}`);
  }
  if (daemon.json?.executable) lines.push(`  exe       ${daemon.json.executable}`);
  return lines.join('\n');
}

function renderAccounts(riverCfg, ink) {
  if (!riverCfg) return [ink.paint(`config River Pilot tidak ditemukan (${riverConfigPath()})`, 'yellow')];
  const lines = [ink.paint('AKUN', 'bold', 'gray'), `  config    ${riverCfg.path}`];
  if (riverCfg.signIns.length) lines.push(`  sign in   ${riverCfg.signIns.join(', ')}`);
  if (riverCfg.providers.length) lines.push(`  provider  ${riverCfg.providers.map((provider) => `${provider.id}${provider.api ? ` (${provider.api})` : ''}`).join(', ')}`);
  if (riverCfg.defaultModel) lines.push(`  model     ${riverCfg.defaultModel}`);
  if (riverCfg.reviewModel) lines.push(`  review    ${riverCfg.reviewModel}`);
  return lines;
}

async function status(ctx) {
  const [daemon, threads, warps, models] = await Promise.all([ctx.client.daemon(['status']), ctx.h.threadList({}), ctx.h.warps(), ctx.h.models()]);
  if (ctx.opts.json) {
    ctx.out(JSON.stringify({ daemon: daemon.json, threads: threads.json, warps: warps.json, models: models.json }, null, 2));
  } else {
    ctx.out(renderStatus({ daemon, threads, warps, models }, ctx.ink));
  }
  ctx.exitCode = daemon.ok ? EXIT.OK : daemon.code;
}

async function runtime(ctx) {
  const [daemon, hosts, route, riverCfg] = await Promise.all([ctx.client.daemon(['status']), ctx.h.hosts(), ctx.h.modelRoute(), Promise.resolve(readRiverConfigSummary())]);
  if (ctx.opts.json) {
    ctx.out(JSON.stringify({ daemon: daemon.json, hosts: hosts.json, modelRoute: route.json, riverConfig: riverCfg }, null, 2));
    ctx.exitCode = daemon.ok ? EXIT.OK : daemon.code;
    return;
  }
  const lines = [daemon.json ? views.renderDaemonStatus(daemon.json, { ink: ctx.ink }) : ctx.ink.paint('daemon tidak terjangkau', 'red')];
  if (hosts.json) lines.push('', views.renderHosts(hosts.json, { ink: ctx.ink }));
  if (route.json) lines.push('', views.renderModelRoute(route.json, { ink: ctx.ink }));
  lines.push('', ...renderAccounts(riverCfg, ctx.ink));
  ctx.out(lines.join('\n'));
}

async function daemon(ctx) {
  if (!ctx.args.length) throw new UsageError('pakai: rp daemon <status|start|stop|run|hosts ...>');
  const result = await ctx.client.daemon(ctx.args, { timeoutSecs: DAEMON_TIMEOUT_SECS });
  if (ctx.opts.json) {
    ctx.out(JSON.stringify(result.json ?? result.stdout, null, 2));
  } else if (ctx.args[0] === 'status' && result.json) {
    ctx.out(views.renderDaemonStatus(result.json, { ink: ctx.ink }));
  } else {
    if (result.stdout) ctx.stdout.write(result.stdout.endsWith('\n') ? result.stdout : `${result.stdout}\n`);
    if (result.stderr) ctx.stderr.write(result.stderr);
  }
  ctx.exitCode = result.code;
}

async function hosts(ctx) {
  const result = await ctx.h.hosts();
  ctx.show(result, (json) => views.renderHosts(json, { ink: ctx.ink }));
}

async function targets(ctx) {
  const result = await ctx.h.targets();
  ctx.show(result, (json) => {
    if (Array.isArray(json) && json.length === 0) return ctx.ink.paint('(belum ada target; memakai daemon di mesin ini)', 'gray');
    return stringify(json);
  });
}

async function target(ctx) {
  const sub = ctx.args[0];
  if (sub === 'add') {
    const o = parseOpts(ctx.args.slice(1), { flags: [], values: ['ssh', 'socket'] });
    const result = await ctx.h.addTarget(needThread(o._[0], 'nama'), { ssh: o.ssh, socket: o.socket });
    ctx.show(result, (json) => (typeof json === 'string' ? json : stringify(json)));
    return;
  }
  if (sub === 'remove') {
    const o = parseOpts(ctx.args.slice(1), { flags: [], values: [] });
    const result = await ctx.h.removeTarget(needThread(o._[0], 'nama'));
    ctx.show(result, (json) => (typeof json === 'string' ? json : stringify(json)));
    return;
  }
  const result = await ctx.h.targets();
  ctx.show(result, (json) => stringify(json));
}

async function search(ctx) {
  const query = ctx.args.join(' ');
  if (!query) throw new UsageError('kata kunci wajib diisi');
  const result = await ctx.h.search(query);
  ctx.show(result, (json) => views.renderSearch(json, { ink: ctx.ink }));
}

async function context(ctx) {
  const o = parseOpts(ctx.args, { flags: [], values: [] });
  const result = await ctx.h.context(needThread(o._[0]));
  ctx.show(result, (json) => views.renderContext(json, { ink: ctx.ink }));
}

async function history(ctx) {
  const o = parseOpts(ctx.args, { flags: [], values: [] });
  const result = await ctx.h.history(needThread(o._[0]));
  ctx.show(result, (json) => stringify(json));
}

async function waiting(ctx) {
  const o = parseOpts(ctx.args, { flags: [], values: [] });
  const result = await ctx.h.waiting(needThread(o._[0]));
  ctx.show(result, (json) => stringify(json));
}

export const runtimeCommands = { status, runtime, daemon, hosts, targets, target, search, context, history, waiting };
