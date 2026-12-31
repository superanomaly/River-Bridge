// Pemformatan murni: warna, waktu, durasi, teks. Tanpa efek samping.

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

export function createInk(enabled) {
  const paint = (text, ...styles) => {
    if (!enabled || styles.length === 0) return String(text);
    const prefix = styles.map((s) => ANSI[s] ?? '').join('');
    return prefix ? `${prefix}${text}${ANSI.reset}` : String(text);
  };
  return { enabled: Boolean(enabled), paint };
}

export function stripAnsi(text) {
  return String(text ?? '').replace(ANSI_RE, '');
}

// Lebar kolom per code point: combining = 0, CJK/emoji lebar = 2, lainnya = 1 (R-1).
const COMBINING_RE = /[\u0300-\u036f\u1ab0-\u1aff\u1dc0-\u1dff\u20d0-\u20ff\ufe20-\ufe2f\ufe00-\ufe0f]/;
function codePointWidth(cp) {
  if (cp === 0x200b || cp === 0x200c || cp === 0x200d || cp === 0xfeff) return 0;
  const ch = String.fromCodePoint(cp);
  if (COMBINING_RE.test(ch)) return 0;
  if (
    (cp >= 0x1100 && cp <= 0x115f) ||
    (cp >= 0x2e80 && cp <= 0x303e) ||
    (cp >= 0x3041 && cp <= 0x33ff) ||
    (cp >= 0x3400 && cp <= 0x4dbf) ||
    (cp >= 0x4e00 && cp <= 0x9fff) ||
    (cp >= 0xa000 && cp <= 0xa4cf) ||
    (cp >= 0xac00 && cp <= 0xd7a3) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xfe30 && cp <= 0xfe4f) ||
    (cp >= 0xff00 && cp <= 0xff60) ||
    (cp >= 0xffe0 && cp <= 0xffe6) ||
    (cp >= 0x1f300 && cp <= 0x1f64f) ||
    (cp >= 0x1f900 && cp <= 0x1f9ff) ||
    (cp >= 0x20000 && cp <= 0x3fffd)
  ) {
    return 2;
  }
  return 1;
}

export function displayWidth(text) {
  let width = 0;
  for (const ch of stripAnsi(text)) width += codePointWidth(ch.codePointAt(0));
  return width;
}

/** Potong teks per code point (tidak memutus surrogate pair) agar muat `limit` kolom. */
export function clip(text, limit) {
  const s = String(text ?? '');
  if (!limit || limit <= 0) return s;
  if (displayWidth(s) <= limit) return s;
  const max = Math.max(1, limit - 1);
  let width = 0;
  let out = '';
  for (const ch of s) {
    const w = codePointWidth(ch.codePointAt(0));
    if (width + w > max) break;
    out += ch;
    width += w;
  }
  return `${out.trimEnd()}…`;
}

export function parseIso(value) {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  if (typeof value !== 'string' || !value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
const pad2 = (n) => String(n).padStart(2, '0');

export function fmtTime(value, now = new Date()) {
  const d = parseIso(value);
  if (!d) return '-';
  const hm = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  if (d.toDateString() === now.toDateString()) return hm;
  const dm = `${pad2(d.getDate())} ${MONTHS[d.getMonth()]}`;
  if (d.getFullYear() === now.getFullYear()) return `${dm} ${hm}`;
  return `${dm} ${d.getFullYear()} ${hm}`;
}

export function fmtRelative(value, now = new Date()) {
  const d = parseIso(value);
  if (!d) return '-';
  const secs = (now.getTime() - d.getTime()) / 1000;
  if (secs < -60) return fmtTime(d, now);
  if (secs < 45) return 'baru saja';
  if (secs < 3600) return `${Math.floor(secs / 60)} mnt lalu`;
  if (secs < 86400) return `${Math.floor(secs / 3600)} j lalu`;
  if (secs < 86400 * 7) return `${Math.floor(secs / 86400)} h lalu`;
  return fmtTime(d, now);
}

export function fmtDuration(seconds) {
  const n = Number(seconds);
  if (!Number.isFinite(n) || n < 0) return '-';
  const secs = Math.floor(n);
  const days = Math.floor(secs / 86400);
  const hours = Math.floor((secs % 86400) / 3600);
  const minutes = Math.floor((secs % 3600) / 60);
  const rest = secs % 60;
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

/** Nilai JSON apa pun menjadi teks pendek yang manusiawi. */
export function asText(value) {
  if (value === undefined || value === null) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) return value.map(asText).filter(Boolean).join(' · ');
  if (typeof value === 'object') {
    for (const key of ['title', 'name', 'label', 'text', 'question', 'id']) {
      const v = value[key];
      if (typeof v === 'string' && v) return v;
    }
    try {
      return JSON.stringify(value);
    } catch {
      return String(value);
    }
  }
  return String(value);
}

/** Serialisasi FIELDS untuk `river-pilot cli act|workflow|backend`: key=text, key:=<json>. */
export function fieldArgs(fields = {}) {
  const out = [];
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined) continue;
    if (typeof value === 'boolean' || typeof value === 'number') {
      out.push(`${key}:=${JSON.stringify(value)}`);
    } else if (typeof value === 'string' && (value === '-' || value === '@-' || value.startsWith('@'))) {
      out.push(`${key}=${value}`);
    } else if (typeof value === 'string') {
      out.push(`${key}=${value}`);
    } else {
      out.push(`${key}:=${JSON.stringify(value)}`);
    }
  }
  return out;
}

// ------------------------------------------------------- fallback ASCII (Windows) -- //

const ASCII_MAP = [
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
];

/** Ganti glyph Unicode tampilan dengan padanan ASCII agar tetap terbaca di konsol lama. */
export function toAscii(text) {
  let s = String(text ?? '');
  for (const [re, rep] of ASCII_MAP) s = s.replace(re, rep);
  return s;
}

/**
 * Apakah keluaran sebaiknya ASCII? Windows memakai Unicode hanya bila konsolnya
 * memang UTF-8 (Windows Terminal, VS Code, ConEmu, mintty). RP_ASCII=1/0 memaksa.
 */
export function preferAscii(env = process.env, platform = process.platform) {
  if (env.RP_ASCII === '1' || env.RP_ASCII === 'true' || env.RP_ASCII === 'always') return true;
  if (env.RP_ASCII === '0' || env.RP_ASCII === 'false' || env.RP_ASCII === 'never') return false;
  if (platform !== 'win32') return false;
  return !(env.WT_SESSION || env.TERM_PROGRAM || env.ConEmuANSI || env.TERM || /utf-?8/i.test(env.LANG ?? ''));
}
