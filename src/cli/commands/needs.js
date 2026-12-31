import * as views from '../../views.js';
import { needThread, parseOpts } from '../args.js';
import { stringify } from '../io.js';

async function needs(ctx) {
  const result = await ctx.h.needs();
  ctx.show(result, (json) => views.renderNeeds(json, { ink: ctx.ink, now: ctx.now }));
}

async function answer(ctx) {
  const o = parseOpts(ctx.args, { flags: ['skip'], values: ['question', 'text', 'choose', 'answers'] });
  const thread = needThread(o._[0]);
  const result = await ctx.h.answer(thread, { question: o.question, text: o.text, choose: o.choose, skip: o.skip, answers: o.answers });
  ctx.show(result, (json) => (typeof json === 'string' ? json : stringify(json)));
}

async function approve(ctx) {
  const o = parseOpts(ctx.args, { flags: ['deny'], values: ['approval'] });
  const thread = needThread(o._[0]);
  const result = await ctx.h.approvePending(thread, { approval: o.approval, deny: o.deny });
  ctx.show(result, (json) => (typeof json === 'string' ? json : stringify(json)));
}

export const needsCommands = { needs, answer, approve };
