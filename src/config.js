// Konfigurasi `rp` dan pencarian executable River Pilot — lintas Windows & Linux/macOS.
//
// Semua config dan state berada di dalam folder kerja proyek (`.rp/`), bukan di
// APPDATA/~/.config. Berkas config ditulis atomik (temp + rename) dan dibatasi
// permission-nya (0600) karena memuat kunci gateway.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Folder kerja proyek ini. SEMUA config, state, peta percakapan, dan catatan pemakaian
// token disimpan di dalam folder ini (subfolder `.rp/`), bukan di APPDATA/~/.config.
export const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const DEFAULT_CONFIG = Object.freeze({
  exe: '',            // path river-pilot(.exe); kosong = deteksi otomatis
  timeoutSecs: 600,   // batas tunggu bawaan `rp say` / `rp send --wait`
  color: 'auto',      // auto | always | never
  lastMessages: 3,    // jumlah pesan untuk `rp last`
  eventCount: 8,      // jumlah aktivitas untuk `rp board`
  defaultModel: '',   // model bawaan untuk `rp new` (kosong = pakai bawaan River Pilot)
  defaultEffort: '',  // effort/reasoning bawaan untuk `rp new` (low | medium | high | max)
  gatewayPort: 8787,       // port `rp serve` (gateway OpenAI-compatible)
  gatewayHost: '127.0.0.1', // antarmuka bind `rp serve`
  gatewayThread: 'OpenAI Gateway', // judul dasar thread gateway
  gatewayThreadMode: 'per-request', // per-request | per-user | shared — per-request: tiap permintaan thread sendiri (paralel)
  gatewayThreadPlacement: 'backlog', // placement thread baru gateway setelah balasan ('' = biarkan di active)
  gatewayCwd: '',          // cwd thread gateway (kosong = bawaan host)
  gatewayAllowedCwds: [],  // allowlist folder kerja untuk `rp.cwd` dari klien (kosong = hanya gatewayCwd)
  gatewayWorktree: false,  // thread gateway di worktree baru
  gatewayFlags: [],        // flag ekstensi untuk thread gateway
  gatewayAllowOverrides: false, // izinkan klien mengisi `rp.cwd`/`rp.flags`/`rp.branch`/`rp.worktree`
  gatewayAllowExternalThreads: false, // izinkan klien memakai `thread_id` yang tidak tercatat di peta gateway
  gatewayModel: '',        // model bawaan gateway (kosong = defaultModel)
  gatewayEffort: '',       // reasoning effort bawaan gateway (kosong = bawaan harness); low|medium|high|max
  gatewayContextWindow: 0, // context window bawaan untuk thread yang dibuat gateway (0 = bawaan River Pilot)
  gatewayMaxTokens: 0,     // batas token output bawaan (0 = tanpa batas)
  gatewayTimeoutSecs: 300, // batas tunggu balasan gateway
  gatewayApiKey: '',       // kunci Bearer gateway (wajib kecuali `rp serve --no-auth`; buat dengan `rp key new`)
  gatewayAllowedOrigins: [], // origin browser yang boleh memanggil gateway (kosong = tidak ada; ['*'] = semua)
  gatewayAllowedHosts: [],   // nilai header Host non-loopback yang diizinkan (kosong = hanya loopback)
  gatewayRateLimitPerMin: 120, // batas permintaan per menit per klien (0 = tanpa batas)
  gatewayMaxConcurrent: 64,    // batas permintaan bersamaan (0 = tanpa batas)
  usageLog: true,          // catat pemakaian token tiap request ke `.rp/usage.jsonl`
});

// Skema validasi ringan: tipe + rentang + himpunan nilai. Kunci di luar daftar ini
// dilaporkan sebagai peringatan (tidak dibuang diam-diam).
const SCHEMA = Object.freeze({
  exe: { type: 'string' },
  timeoutSecs: { type: 'number', min: 1, max: 86400 },
  color: { type: 'string', oneOf: ['auto', 'always', 'never'] },
  lastMessages: { type: 'number', min: 1, max: 100 },
  eventCount: { type: 'number', min: 1, max: 100 },
  defaultModel: { type: 'string' },
  defaultEffort: { type: 'string', oneOf: ['', 'low', 'medium', 'high', 'max'] },
  gatewayPort: { type: 'number', min: 0, max: 65535 },
  gatewayHost: { type: 'string' },
  gatewayThread: { type: 'string' },
  gatewayThreadMode: { type: 'string', oneOf: ['per-request', 'per-user', 'shared'] },
  gatewayThreadPlacement: { type: 'string', oneOf: ['', 'active', 'backlog', 'retired'] },
  gatewayCwd: { type: 'string' },
  gatewayAllowedCwds: { type: 'stringArray' },
  gatewayWorktree: { type: 'boolean' },
  gatewayFlags: { type: 'stringArray' },
  gatewayAllowOverrides: { type: 'boolean' },
  gatewayAllowExternalThreads: { type: 'boolean' },
  gatewayModel: { type: 'string' },
  gatewayEffort: { type: 'string', oneOf: ['', 'low', 'medium', 'high', 'max'] },
  gatewayContextWindow: { type: 'number', min: 0, max: 100_000_000 },
  gatewayMaxTokens: { type: 'number', min: 0, max: 100_000_000 },
  gatewayTimeoutSecs: { type: 'number', min: 1, max: 86400 },
  gatewayApiKey: { type: 'string' },
  gatewayAllowedOrigins: { type: 'stringArray' },
  gatewayAllowedHosts: { type: 'stringArray' },
  gatewayRateLimitPerMin: { type: 'number', min: 0, max: 1_000_000 },
  gatewayMaxConcurrent: { type: 'number', min: 0, max: 10_000 },
  usageLog: { type: 'boolean' },
});

/** Kunci rahasia yang tidak boleh tampil di output default. */
export const SECRET_KEYS = Object.freeze(['gatewayApiKey']);

function homeDir(env) {
  return env.HOME || env.USERPROFILE || os.homedir();
}

/** Folder state milik proyek ini (config, peta thread gateway, catatan token). */
export function stateDir(env = process.env) {
  if (env.RP_STATE_DIR) return path.resolve(env.RP_STATE_DIR);
  return path.join(PROJECT_ROOT, '.rp');
}

/** Lokasi berkas state di dalam folder kerja. */
export function statePath(name, env = process.env) {
  return path.join(stateDir(env), name);
}

/** Lokasi berkas konfigurasi rp — di dalam folder kerja (bisa ditimpa env RP_CONFIG). */
export function configPath(env = process.env, platform = process.platform) {
  if (env.RP_CONFIG) return path.resolve(env.RP_CONFIG);
  return statePath('config.json', env);
}

/** Lokasi config.toml River Pilot sendiri (hanya dibaca untuk ringkasan akun). */
export function riverConfigPath(env = process.env, platform = process.platform) {
  if (platform === 'win32') {
    const base = env.APPDATA || path.join(homeDir(env), 'AppData', 'Roaming');
    return path.join(base, 'river-pilot', 'config.toml');
  }
  const base = env.XDG_CONFIG_HOME || path.join(homeDir(env), '.config');
  return path.join(base, 'river-pilot', 'config.toml');
}

function coerceEnvValue(raw, sample) {
  if (typeof sample === 'number') {
    const n = Number(raw);
    return Number.isFinite(n) ? n : raw;
  }
  if (typeof sample === 'boolean') return /^(1|true|yes|on|0|false|no|off)$/i.test(String(raw)) ? /^(1|true|yes|on)$/i.test(String(raw)) : null;
  if (Array.isArray(sample)) return String(raw).split(',').map((s) => s.trim()).filter(Boolean);
  return raw;
}

/** Validasi satu nilai terhadap skema; mengembalikan { ok, value, reason }. */
export function validateValue(key, value) {
  const rule = SCHEMA[key];
  if (!rule) return { ok: true, value };
  if (rule.type === 'string') {
    if (typeof value !== 'string') return { ok: false, reason: 'harus string' };
    if (rule.oneOf && !rule.oneOf.includes(value)) return { ok: false, reason: `harus salah satu dari: ${rule.oneOf.join(', ')}` };
    return { ok: true, value };
  }
  if (rule.type === 'number') {
    const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
    if (typeof n !== 'number' || !Number.isFinite(n)) return { ok: false, reason: 'harus angka' };
    const int = Math.trunc(n);
    if (rule.min !== undefined && int < rule.min) return { ok: false, reason: `minimal ${rule.min}` };
    if (rule.max !== undefined && int > rule.max) return { ok: false, reason: `maksimal ${rule.max}` };
    return { ok: true, value: int };
  }
  if (rule.type === 'boolean') {
    if (typeof value === 'boolean') return { ok: true, value };
    if (typeof value === 'string') {
      if (/^(1|true|yes|on)$/i.test(value)) return { ok: true, value: true };
      if (/^(0|false|no|off)$/i.test(value)) return { ok: true, value: false };
    }
    return { ok: false, reason: 'harus boolean (true/false)' };
  }
  if (rule.type === 'stringArray') {
    if (Array.isArray(value) && value.every((v) => typeof v === 'string')) return { ok: true, value };
    return { ok: false, reason: 'harus array string' };
  }
  return { ok: true, value };
}

/** Validasi seluruh objek config; mengembalikan config bersih + daftar peringatan. */
export function validateConfig(data, { base = DEFAULT_CONFIG } = {}) {
  const config = { ...DEFAULT_CONFIG, ...(base && typeof base === 'object' ? base : {}) };
  const warnings = [];
  if (!data || typeof data !== 'object' || Array.isArray(data)) return { config, warnings };
  for (const key of Object.keys(DEFAULT_CONFIG)) {
    if (!(key in data)) continue;
    const res = validateValue(key, data[key]);
    if (res.ok) config[key] = res.value;
    else warnings.push(`config.${key}: ${res.reason} (memakai bawaan)`);
  }
  for (const key of Object.keys(data)) {
    if (!(key in DEFAULT_CONFIG)) warnings.push(`config.${key}: kunci tidak dikenal (diabaikan)`);
  }
  return { config, warnings };
}

export function loadConfig(env = process.env, platform = process.platform, overridePath = null) {
  const file = overridePath ? path.resolve(overridePath) : configPath(env, platform);
  let config = { ...DEFAULT_CONFIG };
  const warnings = [];
  let exists = false;
  try {
    const raw = fs.readFileSync(file, 'utf8');
    exists = true;
    let data;
    try {
      data = JSON.parse(raw);
    } catch (err) {
      warnings.push(`${file} bukan JSON valid (${err.message}); memakai bawaan`);
      data = null;
    }
    const result = validateConfig(data);
    config = result.config;
    warnings.push(...result.warnings);
  } catch (err) {
    if (err && err.code !== 'ENOENT') warnings.push(`${file} tidak bisa dibaca (${err.message}); memakai bawaan`);
  }
  for (const key of Object.keys(DEFAULT_CONFIG)) {
    const envKey = `RP_CONFIG_${key.replace(/[A-Z]/g, (c) => `_${c}`).toUpperCase()}`;
    if (env[envKey] !== undefined) {
      const res = validateValue(key, coerceEnvValue(env[envKey], DEFAULT_CONFIG[key]));
      if (res.ok) config[key] = res.value;
      else warnings.push(`${envKey}: ${res.reason} (diabaikan)`);
    }
  }
  if (env.RP_EXE) config.exe = env.RP_EXE;
  return { config, path: file, exists, warning: warnings.length ? warnings.join('; ') : null, warnings };
}

/** Tulis berkas secara atomik (temp + rename) dengan permission 0600 di POSIX. */
export function writeFileAtomic(file, text, { mode = 0o600 } = {}) {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `.${path.basename(file)}.${process.pid}.${Date.now()}.tmp`);
  try {
    fs.writeFileSync(tmp, text, { encoding: 'utf8', mode });
    try {
      fs.chmodSync(tmp, mode);
    } catch {
      /* Windows: chmod terbatas */
    }
    fs.renameSync(tmp, file);
  } catch (err) {
    try {
      fs.unlinkSync(tmp);
    } catch {
      /* abaikan */
    }
    throw err;
  }
  return file;
}

export function saveDefaultConfig({ force = false, env = process.env, platform = process.platform } = {}) {
  const file = configPath(env, platform);
  const existed = fs.existsSync(file);
  if (existed && !force) return { path: file, written: false, existed };
  writeFileAtomic(file, `${JSON.stringify(DEFAULT_CONFIG, null, 2)}\n`);
  return { path: file, written: true, existed };
}

export function saveConfig(config, { env = process.env, platform = process.platform } = {}) {
  const { config: clean, warnings } = validateConfig(config);
  const file = configPath(env, platform);
  writeFileAtomic(file, `${JSON.stringify(clean, null, 2)}\n`);
  if (warnings.length) return Object.assign(file, { warnings });
  return file;
}

/** Baca berkas config apa adanya (objek kosong bila belum ada), untuk update sebagian. */
export function readConfigFile({ env = process.env, platform = process.platform, file = null } = {}) {
  const target = file ? path.resolve(file) : configPath(env, platform);
  try {
    const data = JSON.parse(fs.readFileSync(target, 'utf8'));
    if (data && typeof data === 'object' && !Array.isArray(data)) return { data, path: target };
  } catch {
    /* belum ada / rusak */
  }
  return { data: {}, path: target };
}

/** Set satu kunci di berkas config tanpa menghapus kunci lain (atomik). */
export function setConfigValue(key, value, { env = process.env, platform = process.platform, file = null } = {}) {
  const { data, path: target } = readConfigFile({ env, platform, file });
  const checked = validateValue(key, value);
  if (!checked.ok) throw new Error(`config.${key}: ${checked.reason}`);
  data[key] = checked.value;
  writeFileAtomic(target, `${JSON.stringify(data, null, 2)}\n`);
  return target;
}

/** Hapus satu kunci dari berkas config (atomik). */
export function unsetConfigValue(key, { env = process.env, platform = process.platform, file = null } = {}) {
  const { data, path: target } = readConfigFile({ env, platform, file });
  delete data[key];
  writeFileAtomic(target, `${JSON.stringify(data, null, 2)}\n`);
  return target;
}

/** Sensor nilai rahasia untuk ditampilkan: `sk-rp-3c92…b50d516` → `sk-rp-3c92…` (atau kosong). */
export function maskSecret(value, { reveal = false } = {}) {
  const text = String(value ?? '');
  if (!text) return '';
  if (reveal) return text;
  if (text.length <= 10) return `${text.slice(0, 2)}…`;
  return `${text.slice(0, 10)}…${text.slice(-4)}`;
}

function isFile(candidate) {
  try {
    return Boolean(candidate) && fs.statSync(candidate).isFile();
  } catch {
    return false;
  }
}

function pathDirs(env) {
  const raw = env.PATH ?? env.Path ?? '';
  return String(raw)
    .split(path.delimiter)
    .map((d) => d.replace(/^"+|"+$/g, '').trim())
    .filter(Boolean);
}

/**
 * Cari executable River Pilot. Urutan:
 *   RP_EXE / RIVER_PILOT_EXE → config.exe → PATH → lokasi pemasangan bawaan per OS.
 */
export function findExe({ config = {}, env = process.env, platform = process.platform } = {}) {
  const candidates = [];
  for (const key of ['RP_EXE', 'RIVER_PILOT_EXE']) {
    if (env[key]) candidates.push(env[key]);
  }
  if (config.exe) candidates.push(config.exe);

  const names = platform === 'win32' ? ['river-pilot.exe', 'river-pilot.cmd', 'river-pilot'] : ['river-pilot'];
  for (const dir of pathDirs(env)) {
    for (const name of names) candidates.push(path.join(dir, name));
  }

  if (platform === 'win32') {
    for (const base of [env.LOCALAPPDATA, env.ProgramFiles, env['ProgramFiles(x86)'], env.ProgramData]) {
      if (base) candidates.push(path.join(base, 'River Pilot', 'river-pilot.exe'));
    }
  } else {
    const home = homeDir(env);
    candidates.push(path.join(home, '.local', 'bin', 'river-pilot'));
    candidates.push(path.join(home, '.local', 'share', 'river-pilot', 'daemon', 'current', 'river-pilot-daemon'));
    candidates.push('/usr/local/bin/river-pilot');
    candidates.push('/usr/bin/river-pilot');
    candidates.push('/opt/river-pilot/river-pilot');
  }

  for (const candidate of candidates) {
    if (isFile(candidate)) return candidate;
  }
  return null;
}

/**
 * Ringkasan config.toml River Pilot tanpa menyentuh kredensial:
 * hanya nama sign-in, model bawaan, dan daftar provider (id, nama, baseUrl, api).
 * Catatan: berkas ini milik River Pilot (di luar folder kerja) dan hanya DIBACA.
 */
export function readRiverConfigSummary(env = process.env, platform = process.platform) {
  const file = riverConfigPath(env, platform);
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
  const summary = { path: file, defaultModel: '', defaultWorkspace: '', providers: [], signIns: [], reviewModel: '' };
  let section = '';
  let currentProvider = null;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    if (line.startsWith('[')) {
      const isArray = line.startsWith('[[');
      const name = line.replace(/^\[+/, '').replace(/\]+$/, '').trim();
      if (isArray && name === 'providers') {
        currentProvider = { id: '', name: '', baseUrl: '', api: '', auth: '', ownedBy: [], exceptOwnedBy: [] };
        summary.providers.push(currentProvider);
        section = 'providers-entry';
        continue;
      }
      if (name === 'providers') {
        section = 'providers';
        currentProvider = null;
        continue;
      }
      const signIn = /^signIns\.(.+)$/.exec(name);
      if (signIn) {
        summary.signIns.push(signIn[1]);
        section = 'other';
        continue;
      }
      if (name.startsWith('providers.')) {
        // tabel bersarang dari provider terakhir: providers.dialect, providers.models, ...
        section = 'provider-nested';
        continue;
      }
      section = name;
      continue;
    }
    const m = /^([A-Za-z0-9_.-]+)\s*=\s*(.+)$/.exec(line);
    if (!m) continue;
    const [, key, rawValue] = m;
    const value = rawValue.replace(/^['"]|['"]$/g, '');
    if (section === '') {
      if (key === 'defaultModel') summary.defaultModel = value;
      if (key === 'defaultWorkspace') summary.defaultWorkspace = value;
    } else if (section === 'providers-entry' && currentProvider) {
      if (key === 'id' || key === 'name' || key === 'baseUrl' || key === 'api' || key === 'auth') currentProvider[key] = value;
    } else if (section === 'review' && key === 'model') {
      summary.reviewModel = value;
    }
  }
  return summary;
}

export { SCHEMA as CONFIG_SCHEMA };
