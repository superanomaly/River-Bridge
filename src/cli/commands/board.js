import { DEFAULT_CONFIG } from '../../config.js';
import * as views from '../../views.js';
import { parseOpts } from '../args.js';

async function board(ctx) {
  const o = parseOpts(ctx.args, { flags: [], values: ['events', 'limit'] });
  const result = await ctx.h.board({ limit: o.limit });
  const events = Number(o.events ?? ctx.config.eventCount ?? DEFAULT_CONFIG.eventCount);
  ctx.show(result, (json) => views.renderBoard(json, { ink: ctx.ink, now: ctx.now, events }));
}

async function warps(ctx) {
  const result = await ctx.h.warps();
  ctx.show(result, (json) => views.renderWarps(json, { ink: ctx.ink }));
}

export const boardCommands = { board, warps };
