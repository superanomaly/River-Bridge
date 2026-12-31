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

export function displayWidth(text) {
  return stripAnsi(text).length;
}

export function clip(text, limit) {
  const s = String(text ?? '');
  if (!limit || limit <= 0 || s.length <= limit) return s;
  return `${s.slice(0, Math.max(1, limit - 1)).trimEnd()}…`;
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
