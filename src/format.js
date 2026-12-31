export const ANSI = Object.freeze({
  reset: '\x1b[0m',
  bold: '\x1b[1m',
  dim: '\x1b[2m',
  red: '\x1b[31m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  blue: '\x1b[34m',
  magenta: '\x1b[35m',
  cyan: '\x1b[36m',
  gray: '\x1b[90m',
});

export const ANSI_RE = /\x1b\[[0-9;]*m/g;

const COMBINING_RE = /[\u0300-\u036f\u1ab0-\u1aff\u1dc0-\u1dff\u20d0-\u20ff\ufe20-\ufe2f\ufe00-\ufe0f]/;
const ZERO_WIDTH_CODE_POINTS = new Set([0x200b, 0x200c, 0x200d, 0xfeff]);
const WIDE_RANGES = Object.freeze([
  [0x1100, 0x115f],
  [0x2e80, 0x303e],
  [0x3041, 0x33ff],
  [0x3400, 0x4dbf],
  [0x4e00, 0x9fff],
  [0xa000, 0xa4cf],
  [0xac00, 0xd7a3],
  [0xf900, 0xfaff],
  [0xfe30, 0xfe4f],
  [0xff00, 0xff60],
  [0xffe0, 0xffe6],
  [0x1f300, 0x1f64f],
  [0x1f900, 0x1f9ff],
  [0x20000, 0x3fffd],
]);
const ELLIPSIS_WIDTH = 1;
const SECONDS_PER_MINUTE = 60;
const SECONDS_PER_HOUR = 3600;
const SECONDS_PER_DAY = 86400;
const RELATIVE_GRACE_SECS = 60;
const RELATIVE_JUST_NOW_SECS = 45;
const RELATIVE_DAYS_LIMIT = 7;
const MONTHS = Object.freeze(['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des']);
const TEXT_KEYS = Object.freeze(['title', 'name', 'label', 'text', 'question', 'id']);
const ASCII_REPLACEMENTS = Object.freeze([
  [/\u25CF/g, '*'],
  [/\u25D0/g, '~'],
  [/\u25CB/g, 'o'],
  [/\u2713/g, 'ok'],
  [/\u2715|\u2717/g, 'x'],
  [/\u00B7/g, '-'],
  [/\u2014|\u2013/g, '-'],
  [/\u2026/g, '...'],
  [/\u2192/g, '->'],
  [/\u2190/g, '<-'],
  [/\u2022/g, '*'],
  [/[\u2018\u2019]/g, "'"],
  [/[\u201C\u201D]/g, '"'],
  [/\u00A0/g, ' '],
]);
const ASCII_TRUE = new Set(['1', 'true', 'always']);
const ASCII_FALSE = new Set(['0', 'false', 'never']);

export function createInk(enabled) {
  const paint = (text, ...styles) => {
    if (!enabled || styles.length === 0) return String(text);
    const prefix = styles.map((style) => ANSI[style] ?? '').join('');
    return prefix ? `${prefix}${text}${ANSI.reset}` : String(text);
  };
  return { enabled: Boolean(enabled), paint };
}

export function stripAnsi(text) {
  return String(text ?? '').replace(ANSI_RE, '');
}

function isWideCodePoint(codePoint) {
  return WIDE_RANGES.some(([from, to]) => codePoint >= from && codePoint <= to);
}

function codePointWidth(codePoint) {
  if (ZERO_WIDTH_CODE_POINTS.has(codePoint)) return 0;
  if (COMBINING_RE.test(String.fromCodePoint(codePoint))) return 0;
  return isWideCodePoint(codePoint) ? 2 : 1;
}

export function displayWidth(text) {
  let width = 0;
  for (const char of stripAnsi(text)) width += codePointWidth(char.codePointAt(0));
  return width;
}

export function clip(text, limit) {
  const value = String(text ?? '');
  if (!limit || limit <= 0) return value;
  if (displayWidth(value) <= limit) return value;
  const budget = Math.max(1, limit - ELLIPSIS_WIDTH);
  let width = 0;
  let out = '';
  for (const char of value) {
    const charWidth = codePointWidth(char.codePointAt(0));
    if (width + charWidth > budget) break;
    out += char;
    width += charWidth;
  }
  return `${out.trimEnd()}…`;
}

export function parseIso(value) {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  if (typeof value !== 'string' || !value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

const pad2 = (number) => String(number).padStart(2, '0');

export function fmtTime(value, now = new Date()) {
  const date = parseIso(value);
  if (!date) return '-';
  const time = `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
  if (date.toDateString() === now.toDateString()) return time;
  const day = `${pad2(date.getDate())} ${MONTHS[date.getMonth()]}`;
  if (date.getFullYear() === now.getFullYear()) return `${day} ${time}`;
  return `${day} ${date.getFullYear()} ${time}`;
}

export function fmtRelative(value, now = new Date()) {
  const date = parseIso(value);
  if (!date) return '-';
  const seconds = (now.getTime() - date.getTime()) / 1000;
  if (seconds < -RELATIVE_GRACE_SECS) return fmtTime(date, now);
  if (seconds < RELATIVE_JUST_NOW_SECS) return 'baru saja';
  if (seconds < SECONDS_PER_HOUR) return `${Math.floor(seconds / SECONDS_PER_MINUTE)} mnt lalu`;
  if (seconds < SECONDS_PER_DAY) return `${Math.floor(seconds / SECONDS_PER_HOUR)} j lalu`;
  if (seconds < SECONDS_PER_DAY * RELATIVE_DAYS_LIMIT) return `${Math.floor(seconds / SECONDS_PER_DAY)} h lalu`;
  return fmtTime(date, now);
}

export function fmtDuration(seconds) {
  const amount = Number(seconds);
  if (!Number.isFinite(amount) || amount < 0) return '-';
  const total = Math.floor(amount);
  const days = Math.floor(total / SECONDS_PER_DAY);
  const hours = Math.floor((total % SECONDS_PER_DAY) / SECONDS_PER_HOUR);
  const minutes = Math.floor((total % SECONDS_PER_HOUR) / SECONDS_PER_MINUTE);
  const rest = total % SECONDS_PER_MINUTE;
  const parts = [];
  if (days) parts.push(`${days} hr`);
  if (hours) parts.push(`${hours} j`);
  if (minutes) parts.push(`${minutes} mnt`);
  if (parts.length === 0) parts.push(`${rest} dtk`);
  return parts.join(' ');
}

export function pick(obj, ...keys) {
  if (!obj || typeof obj !== 'object') return undefined;
  for (const key of keys) {
    const value = obj[key];
    if (value !== undefined && value !== null && value !== '' && !(Array.isArray(value) && value.length === 0)) return value;
  }
  return undefined;
}

export function asText(value) {
  if (value === undefined || value === null) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) return value.map(asText).filter(Boolean).join(' · ');
  if (typeof value === 'object') {
    for (const key of TEXT_KEYS) {
      const candidate = value[key];
      if (typeof candidate === 'string' && candidate) return candidate;
    }
    try {
      return JSON.stringify(value);
    } catch {
      return String(value);
    }
  }
  return String(value);
}

export function fieldArgs(fields = {}) {
  const out = [];
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined) continue;
    if (typeof value === 'string') out.push(`${key}=${value}`);
    else out.push(`${key}:=${JSON.stringify(value)}`);
  }
  return out;
}

export function toAscii(text) {
  let value = String(text ?? '');
  for (const [pattern, replacement] of ASCII_REPLACEMENTS) value = value.replace(pattern, replacement);
  return value;
}

export function preferAscii(env = process.env, platform = process.platform) {
  if (ASCII_TRUE.has(env.RP_ASCII)) return true;
  if (ASCII_FALSE.has(env.RP_ASCII)) return false;
  if (platform !== 'win32') return false;
  return !(env.WT_SESSION || env.TERM_PROGRAM || env.ConEmuANSI || env.TERM || /utf-?8/i.test(env.LANG ?? ''));
}
