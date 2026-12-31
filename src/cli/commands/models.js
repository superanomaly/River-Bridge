import { UsageError } from '../../errors.js';
import * as views from '../../views.js';
import { checkEffort, needThread, parseOpts } from '../args.js';
import { stringify } from '../io.js';

function parseContextWindow(raw) {
  if (raw === undefined) return undefined;
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) throw new UsageError('--context-window harus bilangan bulat > 0');
  return value;
}

async function models(ctx) {
  const result = await ctx.h.models();
  ctx.show(result, (json) => views.renderModels(json, { ink: ctx.ink }));
}

async function modelRoute(ctx) {
  const result = await ctx.h.modelRoute();
  ctx.show(result, (json) => views.renderModelRoute(json, { ink: ctx.ink }));
}

async function model(ctx) {
  const o = parseOpts(ctx.args, { flags: [], values: ['model', 'effort', 'context-window'] });
  const thread = needThread(o._[0]);
  const effort = o.effort === undefined ? undefined : checkEffort(o.effort);
  const contextWindow = parseContextWindow(o['context-window']);
  const result = await ctx.h.setModel(thread, { model: o.model, effort, contextWindow });
  ctx.show(result, (json) => (typeof json === 'string' ? json : stringify(json)));
}

async function effort(ctx) {
  const o = parseOpts(ctx.args, { flags: [], values: [] });
  const thread = needThread(o._[0]);
  const level = checkEffort(o._[1]);
  if (!level) throw new UsageError('level effort wajib diisi: low, medium, high, max');
  const result = await ctx.h.setModel(thread, { effort: level });
  ctx.show(result, (json) => (typeof json === 'string' ? json : stringify(json)));
}

async function approveRequest(ctx) {
  const o = parseOpts(ctx.args, { flags: ['deny'], values: ['request'] });
  const thread = needThread(o._[0]);
  const result = await ctx.h.approveRequest(thread, { request: o.request, allow: !o.deny });
  ctx.show(result, (json) => (typeof json === 'string' ? json : stringify(json)));
}

async function cancelTool(ctx) {
  const o = parseOpts(ctx.args, { flags: [], values: ['call'] });
  const thread = needThread(o._[0]);
  const call = needThread(o.call, 'call');
  ctx.show(await ctx.h.cancelTool(thread, call), null);
}

async function kill(ctx) {
  const o = parseOpts(ctx.args, { flags: ['with-tools'], values: [] });
  const thread = needThread(o._[0]);
  ctx.show(await ctx.h.killThread(thread, { withTools: o['with-tools'] }), null);
}

export const modelCommands = {
  models,
  'model-route': modelRoute,
  model,
  effort,
  'approve-request': approveRequest,
  'cancel-tool': cancelTool,
  kill,
};
