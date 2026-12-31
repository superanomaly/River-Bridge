import { clip, fmtTime, fmtRelative, fmtDuration, pick, asText, displayWidth } from './format.js';
import { defaultContextWindowFor } from './gateway/model-defaults.js';

const THOUSAND = 1_000;
const MILLION = 1_000_000;

const ID_CHARS = 8;
const TITLE_WIDTH = 40;
const MODEL_WIDTH = 28;
const MESSAGE_WIDTH = 160;
const QUESTION_WIDTH = 80;
const THREAD_TITLE_WIDTH = 50;
const SEARCH_TITLE_WIDTH = 40;
const SEARCH_SNIPPET_WIDTH = 140;
const BOARD_SUMMARY_WIDTH = 100;
const ACTOR_WIDTH = 22;
const EVENT_KIND_WIDTH = 10;
const SKILL_DESCRIPTION_WIDTH = 90;
const MAX_LISTED_SKILLS = 40;
const DEFAULT_TRANSCRIPT_LIMIT = 20;
const DEFAULT_BOARD_EVENTS = 8;
const COLUMN_SEPARATOR = '  ';
const UNREAD_BADGE = '● belum dibaca';

const STATUS_ICON = {
  running: '●',
  waiting: '◐',
  delegating: '◐',
  idle: '○',
  failed: '✕',
  disconnected: '✕',
  killed: '✕',
};

const STATUS_STYLE = {
  running: ['green'],
  waiting: ['yellow'],
  delegating: ['yellow'],
  idle: ['gray'],
  failed: ['red'],
  disconnected: ['red'],
  killed: ['red'],
};

export function statusCell(status, ink) {
  const s = String(status ?? '?');
  const icon = STATUS_ICON[s] ?? '·';
  const styles = STATUS_STYLE[s] ?? [];
  return ink.paint(`${icon} ${s}`, ...styles);
}

export function table(rows, { ink, maxWidth = 0 } = {}) {
  if (!rows || rows.length === 0) return '';
  const widths = [];
  for (const row of rows) {
    row.forEach((cell, i) => {
      widths[i] = Math.max(widths[i] ?? 0, displayWidth(cell));
    });
  }
  const pad = (text, width) => text + ' '.repeat(Math.max(0, width - displayWidth(text)));
  const lines = rows.map((row) => {
    const cells = row.map((cell, i) => (i === row.length - 1 ? cell : pad(cell, widths[i])));
    let line = cells.join(COLUMN_SEPARATOR).replace(/\s+$/, '');
    if (maxWidth > 0 && displayWidth(line) > maxWidth) line = clip(line, maxWidth);
    return line;
  });
  return lines.join('\n');
}

function header(ink, ...cells) {
  return cells.map((c) => ink.paint(String(c).toUpperCase(), 'bold', 'gray'));
}

function id8(id) {
  return String(id ?? '').slice(0, ID_CHARS);
}

function titleOf(item) {
  return pick(item, 'title', 'label', 'name') ?? '-';
}

export function renderThreads(threads, { ink, now = new Date(), warpNames = null } = {}) {
  if (!Array.isArray(threads)) return '';
  if (threads.length === 0) return ink.paint('(tidak ada thread)', 'gray');
  const hasUnread = threads.some((t) => t.unread);
  const hasTools = threads.some((t) => t.runningTools > 0);
  const rows = [header(ink, '', 'STATUS', 'JUDUL', 'WARP', 'PLACE', 'ID', 'MODEL', 'EFFORT', 'TERAKHIR', ...(hasUnread ? [''] : []), ...(hasTools ? ['TOOLS'] : []))];
  for (const t of threads) {
    const warp = t.warp ? (warpNames?.get(t.warp) ?? id8(t.warp)) : '-';
    rows.push([
      '',
      statusCell(t.status, ink),
      clip(titleOf(t), TITLE_WIDTH),
      warp,
      t.placement ?? '-',
      id8(t.id),
      clip(String(t.model || '-').split('/').pop(), MODEL_WIDTH),
      t.effort ? ink.paint(String(t.effort), 'magenta') : '-',
      fmtRelative(t.lastMessage?.at ?? t.lastUsedAt, now),
      ...(hasUnread ? [t.unread ? ink.paint(UNREAD_BADGE, 'cyan') : ''] : []),
      ...(hasTools ? [t.runningTools > 0 ? ink.paint(String(t.runningTools), 'yellow') : ''] : []),
    ]);
  }
  return table(rows, { ink });
}

export function renderThreadDetail(data, { ink, now = new Date() } = {}) {
  if (!data || !data.thread) return '';
  const t = data.thread;
  const out = [];
  out.push(ink.paint(titleOf(t), 'bold'));
  out.push(`  ${statusCell(t.status, ink)}  ${ink.paint(id8(t.id), 'gray')}${t.unread ? ink.paint(`  ${UNREAD_BADGE}`, 'cyan') : ''}`);
  out.push(`  model     ${t.model || '-'}${t.effort ? `  effort ${ink.paint(String(t.effort), 'magenta')}` : ''}`);
  if (t.placement) out.push(`  place     ${t.placement}${t.warp ? ` · warp ${t.warp}` : ''}`);
  if (t.parent) out.push(`  parent    ${id8(t.parent)}`);
  if (t.cwd) out.push(`  cwd       ${t.cwd}`);
  if (t.branch) out.push(`  branch    ${t.branch}${t.head ? ` @ ${id8(t.head)}` : ''}`);
  if (t.persistent) out.push(`  persistent${t.nextTickAt ? ` · tick berikutnya ${fmtTime(t.nextTickAt, now)}` : ''}`);
  if (t.runningTools > 0) out.push(`  tools     ${t.runningTools} berjalan`);
  if (t.queued > 0) out.push(`  antrean   ${t.queued}`);
  out.push(`  terakhir  ${fmtRelative(t.lastUsedAt, now)}`);
  const messages = Array.isArray(data.messages) ? data.messages : [];
  if (messages.length) {
    out.push('');
    out.push(ink.paint('PESAN TERAKHIR', 'bold', 'gray'));
    for (const m of messages) {
      const who = m.kind === 'user' ? ink.paint('anda', 'cyan') : ink.paint('thread', 'green');
      out.push(`  ${ink.paint(fmtTime(m.at, now), 'gray')} ${who}  ${clip(String(m.text ?? '').replace(/\s+/g, ' '), MESSAGE_WIDTH)}`);
    }
  }
  return out.join('\n');
}

export function renderNeeds(needs, { ink, now = new Date() } = {}) {
  if (!Array.isArray(needs)) return '';
  if (needs.length === 0) return ink.paint('(tidak ada yang menunggu Anda)', 'gray');
  const out = [ink.paint(`${needs.length} menunggu Anda`, 'bold', 'yellow'), ''];
  for (const n of needs) {
    const kind = n.kind ?? 'item';
    const badge = kind === 'approval' ? ink.paint('APPROVAL', 'magenta') : kind === 'decision' ? ink.paint('DECISION', 'yellow') : ink.paint('QUESTION', 'cyan');
    out.push(`${badge}  ${ink.paint(clip(String(n.title ?? n.question ?? n.id ?? '?'), QUESTION_WIDTH), 'bold')}`);
    if (n.threadId) out.push(`  ${ink.paint('thread', 'gray')}  ${id8(n.threadId)}  ${clip(String(n.threadTitle ?? ''), THREAD_TITLE_WIDTH)}`);
    if (n.id) out.push(`  ${ink.paint('id', 'gray')}      ${n.id}`);
    if (n.questionId) out.push(`  ${ink.paint('tanya', 'gray')}   ${n.questionId}`);
    if (n.blockedOn || n.blocked_on) out.push(`  ${ink.paint('tunggu', 'gray')}  ${n.blockedOn ?? n.blocked_on}`);
    if (Array.isArray(n.options) && n.options.length) out.push(`  ${ink.paint('pilihan', 'gray')} ${n.options.join(' | ')}`);
    if (n.at || n.createdAt) out.push(`  ${ink.paint('waktu', 'gray')}   ${fmtTime(n.at ?? n.createdAt, now)}`);
    out.push('');
  }
  return out.join('\n').trimEnd();
}

export function renderWarps(warps, { ink } = {}) {
  if (!Array.isArray(warps)) return '';
  if (warps.length === 0) return ink.paint('(tidak ada warp)', 'gray');
  const rows = [header(ink, 'WARP', 'ID', 'JALAN', 'TUNGGU', 'IDLE', 'GAGAL')];
  for (const w of warps) {
    const c = w.counts ?? {};
    rows.push([
      titleOf(w),
      id8(w.id),
      ink.paint(String(c.running ?? 0), c.running ? 'green' : 'gray'),
      ink.paint(String(c.waiting ?? 0), c.waiting ? 'yellow' : 'gray'),
      ink.paint(String(c.idle ?? 0), 'gray'),
      ink.paint(String(c.failed ?? 0), c.failed ? 'red' : 'gray'),
    ]);
  }
  return table(rows, { ink });
}

export function renderBoard(entries, { ink, now = new Date(), events = DEFAULT_BOARD_EVENTS } = {}) {
  if (!Array.isArray(entries)) return '';
  const out = [];
  for (const entry of entries) {
    const stats = entry.stats ?? {};
    const th = stats.threads ?? {};
    const prs = entry.prs ?? {};
    out.push(ink.paint('STATUS BOARD', 'bold'));
    out.push(
      `  thread  ${ink.paint(String(th.running ?? 0) + ' jalan', 'green')}  ${ink.paint(String(th.waiting ?? 0) + ' tunggu', 'yellow')}  ${ink.paint(String(th.idle ?? 0) + ' idle', 'gray')}  ${ink.paint(String(th.failed ?? 0) + ' gagal', th.failed ? 'red' : 'gray')}`,
    );
    out.push(`  warp    ${stats.warpsActive ?? 0} aktif · tanya menunggu ${stats.questionsPending ?? 0} · worker hari ini ${stats.workersSpawnedToday ?? 0} · PR merge hari ini ${stats.prsMergedToday ?? 0}`);
    out.push(`  PR      ${prs.open ?? 0} terbuka · ${prs.green ?? 0} hijau · ${prs.awaitingApproval ?? 0} menunggu approval · ${prs.rateLimited ?? 0} dibatasi`);
    const list = entry.activity?.events ?? [];
    if (list.length) {
      out.push('');
      out.push(ink.paint(`AKTIVITAS (${Math.min(events, list.length)} dari ${list.length})`, 'bold', 'gray'));
      for (const ev of list.slice(0, events)) {
        const actor = ev.actorThread?.label ?? ev.actorThread?.title ?? ev.actorKind ?? '-';
        const parts = Array.isArray(ev.parts) ? ev.parts : [];
        const textPart = parts.find((p) => p.kind === 'text' && p.label && !p.target);
        const summary = clip(asText(ev.sourceText ?? textPart?.title ?? '').replace(/\s+/g, ' '), BOARD_SUMMARY_WIDTH);
        out.push(`  ${ink.paint(fmtTime(ev.at, now), 'gray')}  ${ink.paint(String(ev.kind ?? '-').padEnd(EVENT_KIND_WIDTH), 'cyan')} ${clip(String(actor), ACTOR_WIDTH).padEnd(ACTOR_WIDTH)}  ${summary}`);
      }
    }
    out.push('');
  }
  return out.join('\n').trimEnd();
}

function formatContextWindow(model) {
  const reported = Number(model?.contextWindow ?? model?.context_window);
  const tokens = Number.isFinite(reported) && reported > 0 ? reported : defaultContextWindowFor(model?.id);
  if (!tokens) return '-';
  if (tokens >= MILLION) return `${tokens / MILLION}M`;
  if (tokens >= THOUSAND) return `${Math.round(tokens / THOUSAND)}K`;
  return String(tokens);
}

export function renderModels(data, { ink } = {}) {
  if (!data) return '';
  const models = Array.isArray(data.models) ? data.models : [];
  const out = [ink.paint(`MODEL (${models.length})`, 'bold', 'gray')];
  const rows = [header(ink, 'ID', 'PROVIDER', 'API', 'EFFORT', 'CONTEXT', 'BADGE')];
  for (const m of models) {
    const badge = m.offer?.badge ?? '';
    rows.push([
      m.id ?? '-',
      m.provider ?? '-',
      m.api ?? '-',
      Array.isArray(m.efforts) ? m.efforts.join('/') : '-',
      formatContextWindow(m),
      badge,
    ]);
  }
  out.push(table(rows, { ink }));
  if (Array.isArray(data.unavailable) && data.unavailable.length) {
    out.push(ink.paint(`  tidak tersedia: ${data.unavailable.join(', ')}`, 'gray'));
  }
  if (Array.isArray(data.errors) && data.errors.length) {
    out.push(ink.paint(`  error: ${data.errors.map(asText).join('; ')}`, 'red'));
  }
  return out.join('\n');
}

export function renderModelRoute(route, { ink } = {}) {
  if (!route) return '';
  const lines = [];
  lines.push(ink.paint('RUTE MODEL AKTIF', 'bold', 'gray'));
  lines.push(`  model     ${route.model ?? '-'}`);
  lines.push(`  provider  ${route.providerName ?? route.provider ?? '-'} (${route.groupName ?? route.group ?? '-'})`);
  lines.push(`  api       ${route.api ?? '-'}`);
  lines.push(`  endpoint  ${route.baseUrl ?? '-'}`);
  lines.push(`  auth      ${route.auth ?? '-'}${route.account ? ` · akun ${route.account}` : ''}`);
  return lines.join('\n');
}

export function renderSearch(data, { ink } = {}) {
  if (!data) return '';
  const list = Array.isArray(data) ? data : Array.isArray(data.results) ? data.results : [];
  if (list.length === 0) return ink.paint('(tidak ada hasil)', 'gray');
  const out = [];
  for (const r of list) {
    const titleText = clip(String(r.threadTitle ?? r.title ?? id8(r.threadId ?? r.id) ?? '-'), SEARCH_TITLE_WIDTH);
    const snippet = clip(String(r.snippet ?? r.text ?? r.excerpt ?? '').replace(/\s+/g, ' '), SEARCH_SNIPPET_WIDTH);
    out.push(`${ink.paint('›', 'gray')} ${ink.paint(titleText, 'bold')} ${ink.paint(id8(r.threadId ?? r.id ?? ''), 'gray')}`);
    if (snippet) out.push(`  ${snippet}`);
  }
  return out.join('\n');
}

export function renderTranscript(page, { ink, now = new Date(), limit = DEFAULT_TRANSCRIPT_LIMIT } = {}) {
  if (!page) return '';
  const items = Array.isArray(page.items) ? page.items : [];
  if (items.length === 0) return ink.paint('(halaman kosong)', 'gray');
  const out = [];
  for (const it of items.slice(0, limit)) {
    const who = it.kind === 'user' ? ink.paint('anda', 'cyan') : it.kind === 'assistant' ? ink.paint('thread', 'green') : ink.paint(String(it.kind ?? 'item'), 'gray');
    const text = it.text ?? it.message?.text ?? (Array.isArray(it.message?.content) ? asText(it.message.content) : '') ?? '';
    out.push(`${ink.paint(fmtTime(it.at, now), 'gray')} ${who}  ${clip(String(text).replace(/\s+/g, ' '), MESSAGE_WIDTH)}`);
  }
  if (page.before) out.push(ink.paint(`  (ada halaman sebelumnya: --before ${page.before})`, 'gray'));
  return out.join('\n');
}

export function renderContext(data, { ink } = {}) {
  if (!data) return '';
  const docs = Array.isArray(data.docs) ? data.docs : [];
  const skills = Array.isArray(data.skills) ? data.skills : [];
  const lines = [ink.paint('KONTEKS THREAD', 'bold', 'gray')];
  lines.push(`  dokumen  ${docs.length ? docs.map(asText).join(', ') : '-'}`);
  lines.push(`  skill    ${skills.length}`);
  for (const s of skills.slice(0, MAX_LISTED_SKILLS)) {
    lines.push(`    · ${ink.paint(String(s.name ?? '-'), 'bold')} ${ink.paint(clip(String(s.description ?? '').replace(/\s+/g, ' '), SKILL_DESCRIPTION_WIDTH), 'gray')}`);
  }
  return lines.join('\n');
}

export function renderHosts(data, { ink } = {}) {
  if (!data) return '';
  const entries = Array.isArray(data) ? data : [data];
  const lines = [ink.paint('HOST', 'bold', 'gray')];
  for (const entry of entries) {
    const self = entry.self ?? {};
    const hosts = Array.isArray(entry.hosts) ? entry.hosts : [];
    lines.push(`  self  ${ink.paint(String(self.name ?? '-'), 'bold')}  ${id8(self.id)}  os ${self.os ?? '-'}  home ${self.home ?? '-'}${entry.target ? `  target ${entry.target}` : ''}`);
    for (const h of hosts) {
      lines.push(`  host  ${ink.paint(String(h.name ?? '-'), 'bold')}  ${id8(h.id ?? '')}  ${h.os ?? '-'}  ${h.home ?? ''}`);
    }
    if (hosts.length === 0) lines.push(ink.paint('  (belum ada host tertaut)', 'gray'));
  }
  return lines.join('\n');
}

export function renderDaemonStatus(data, { ink } = {}) {
  if (!data) return '';
  const t = data.threads ?? {};
  const lines = [];
  lines.push(`  daemon    ${data.running ? ink.paint('running', 'green') : ink.paint('berhenti', 'red')} · pid ${data.pid ?? '-'} · ${data.version ?? '-'}${data.build ? ` (${data.build})` : ''}`);
  lines.push(`  host      ${data.name ?? '-'} (${id8(data.host)})`);
  lines.push(`  uptime    ${fmtDuration(data.uptimeSecs)}`);
  lines.push(`  executable ${data.executable ?? '-'}`);
  lines.push(`  threads   ${t.total ?? 0} total · ${t.running ?? 0} jalan · ${t.waiting ?? 0} tunggu · ${t.turns ?? 0} turn${t.draining ? ' · draining' : ''}`);
  if (Array.isArray(data.clients) && data.clients.length) lines.push(`  klien     ${data.clients.map((c) => `${c.name ?? '?'} (level ${c.linkLevel ?? '?'})`).join(', ')}`);
  return lines.join('\n');
}

export function renderDoctor(report, { ink } = {}) {
  const out = [];
  for (const line of report.lines) {
    const mark = line.ok ? ink.paint('✓', 'green') : line.warn ? ink.paint('!', 'yellow') : ink.paint('✗', 'red');
    out.push(`${mark} ${String(line.label).padEnd(18)} ${line.value}`);
  }
  return out.join('\n');
}
