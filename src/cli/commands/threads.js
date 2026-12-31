import { UsageError } from '../../errors.js';
import * as views from '../../views.js';
import { checkEffort, needThread, parseOpts } from '../args.js';
import { resolveMessage, stringify } from '../io.js';

const PLACEMENTS = Object.freeze(['active', 'backlog', 'retired']);

function placementOf(value, { required = false } = {}) {
  if (!value) {
    if (required) throw new UsageError('placement wajib diisi: active, backlog, atau retired');
    return undefined;
  }
  if (!PLACEMENTS.includes(value)) {
    throw new UsageError(`placement harus active, backlog, atau retired (diberi: ${value})`);
  }
  return value;
}

async function threads(ctx) {
  const o = parseOpts(ctx.args, { flags: ['unread', 'needs-human'], values: ['warp', 'status', 'placement'] });
  const placement = placementOf(o.placement);
  const [list, warps] = await Promise.all([
    ctx.h.threadList({ warp: o.warp, status: o.status, placement, unread: o.unread, needsHuman: o['needs-human'] }),
    ctx.h.warps(),
  ]);
  const warpNames = new Map(Array.isArray(warps.json) ? warps.json.map((warp) => [warp.id, warp.name]) : []);
  ctx.show(list, (json) => views.renderThreads(json, { ink: ctx.ink, now: ctx.now, warpNames }));
}

async function show(ctx) {
  const o = parseOpts(ctx.args, { flags: [], values: ['messages'], aliases: { m: 'messages' } });
  const result = await ctx.h.threadShow(needThread(o._[0]), { messages: o.messages });
  ctx.show(result, (json) => views.renderThreadDetail(json, { ink: ctx.ink, now: ctx.now }));
}

async function create(ctx) {
  const o = parseOpts(ctx.args, {
    flags: ['worktree', 'wait', 'stdin'],
    values: ['title', 'cwd', 'model', 'effort', 'branch', 'host', 'key', 'flag', 'timeout'],
  });
  const message = await resolveMessage(o._, { stdin: o.stdin });
  if (!message) throw new UsageError('pesan wajib diisi: rp new "kerjakan ..."');
  const result = await ctx.h.create(message, {
    cwd: o.cwd,
    title: o.title,
    model: o.model ?? ctx.config.defaultModel ?? '',
    effort: checkEffort(o.effort ?? ctx.config.defaultEffort ?? '') ?? '',
    worktree: o.worktree,
    branch: o.branch,
    key: o.key,
    wait: o.wait,
    timeoutSecs: o.timeout,
    host: o.host,
    flags: o.flag,
  });
  ctx.show(result, (json) => (typeof json === 'string' ? json : stringify(json)));
}

async function send(ctx) {
  const o = parseOpts(ctx.args, { flags: ['steer', 'wait', 'stdin'], values: ['key', 'timeout'] });
  const thread = needThread(o._[0]);
  const message = await resolveMessage(o._.slice(1), { stdin: o.stdin });
  if (!message) throw new UsageError('pesan wajib diisi: rp send <thread> "pesan"');
  const result = await ctx.h.send(thread, message, { steer: o.steer, wait: o.wait, key: o.key, timeoutSecs: o.timeout });
  ctx.show(result, (json) => (typeof json === 'string' ? json : stringify(json)));
}

async function wait(ctx) {
  const o = parseOpts(ctx.args, { flags: [], values: ['timeout'] });
  const thread = needThread(o._[0]);
  const request = needThread(o._[1], 'request');
  const result = await ctx.h.wait(thread, request, { timeoutSecs: o.timeout });
  ctx.show(result, (json) => (typeof json === 'string' ? json : stringify(json)));
}

async function stop(ctx) {
  const o = parseOpts(ctx.args, { flags: [], values: [] });
  ctx.show(await ctx.h.stop(needThread(o._[0])), null);
}

async function move(ctx) {
  const o = parseOpts(ctx.args, { flags: [], values: ['warp'] });
  const thread = needThread(o._[0]);
  const placement = placementOf(o._[1]);
  ctx.show(await ctx.h.move(thread, placement, { warp: o.warp }), null);
}

async function rename(ctx) {
  const o = parseOpts(ctx.args, { flags: [], values: [] });
  const thread = needThread(o._[0]);
  const title = o._.slice(1).join(' ');
  if (!title) throw new UsageError('judul wajib diisi');
  ctx.show(await ctx.h.rename(thread, title), null);
}

async function flag(ctx) {
  const o = parseOpts(ctx.args, { flags: ['off'], values: [] });
  const thread = needThread(o._[0]);
  const flagName = needThread(o._[1], 'flag');
  ctx.show(await ctx.h.flag(thread, flagName, { on: !o.off }), null);
}

async function transcript(ctx) {
  const o = parseOpts(ctx.args, { flags: [], values: ['before', 'limit'] });
  const thread = needThread(o._[0]);
  const result = await ctx.h.transcript(thread, { before: o.before });
  ctx.show(result, (json) => views.renderTranscript(json, { ink: ctx.ink, now: ctx.now, limit: Number(o.limit ?? 20) }));
}

export const threadCommands = {
  threads,
  ls: threads,
  list: threads,
  show,
  new: create,
  send,
  wait,
  stop,
  move,
  rename,
  flag,
  transcript,
};
