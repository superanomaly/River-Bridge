import { DEFAULT_CONFIG } from '../../config.js';
import { UsageError } from '../../errors.js';
import { clip, fmtTime, pick } from '../../format.js';
import { parseOpts } from '../args.js';
import { stringify } from '../io.js';

function renderChiefMessage(json, { ink, now, count }) {
  if (typeof json === 'string') return json;
  if (Array.isArray(json?.messages)) {
    const withText = json.messages.filter((message) => String(message.text ?? message.excerpt ?? '').trim());
    return withText
      .slice(-count)
      .map((message) => {
        const when = ink.paint(fmtTime(message.at, now), 'gray');
        const who = message.kind === 'user' ? ink.paint('you', 'cyan') : ink.paint('chief', 'green');
        const text = clip(String(message.text ?? message.excerpt ?? '').replace(/\s+/g, ' '), 600);
        return `${when} ${who}  ${text}`;
      })
      .join('\n');
  }
  if (typeof json?.text === 'string') return json.text;
  return stringify(json);
}

async function say(ctx) {
  const o = parseOpts(ctx.args, { flags: ['wait', 'no-wait'], values: ['timeout', 'thread', 'key'], aliases: { t: 'timeout' } });
  const message = o._.join(' ');
  if (!message) throw new UsageError('message is required: rp say "hello"');
  const result = await ctx.h.chiefSay(message, { wait: !o['no-wait'], timeoutSecs: o.timeout, thread: o.thread, key: o.key });
  ctx.show(result, (json) => {
    if (typeof json === 'string') return json;
    const text = pick(json, 'reply', 'text', 'message', 'excerpt', 'response');
    return text !== undefined ? String(text) : stringify(json);
  });
}

async function last(ctx) {
  const o = parseOpts(ctx.args, { flags: [], values: ['count', 'timeout'], aliases: { n: 'count' } });
  if (o._[0]) {
    const message = o._.join(' ');
    const sent = await ctx.h.chiefSay(message, { wait: true, timeoutSecs: o.timeout });
    ctx.show(sent, (json) => (typeof json === 'string' ? json : stringify(json)));
    return;
  }
  const count = Number(o.count ?? ctx.config.lastMessages ?? DEFAULT_CONFIG.lastMessages);
  const result = await ctx.client.cli(['chief']);
  ctx.show(result, (json) => renderChiefMessage(json, { ink: ctx.ink, now: ctx.now, count }));
}

export const conversationCommands = { say, last, chief: last };
