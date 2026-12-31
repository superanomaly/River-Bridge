// Konfigurasi `rp` dan pencarian executable River Pilot — lintas Windows & Linux/macOS.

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
  defaultEffort: '',  // effort/reasoning bawaan untuk `rp new` (low | high | max | ...)
  gatewayPort: 8787,       // port `rp serve` (gateway OpenAI-compatible)
  gatewayHost: '127.0.0.1', // antarmuka bind `rp serve`
  gatewayThread: 'OpenAI Gateway', // judul dasar thread gateway
  gatewayThreadMode: 'per-request', // per-request | per-user | shared — per-request: tiap permintaan thread sendiri (paralel)
  gatewayThreadPlacement: 'backlog', // placement thread baru gateway setelah balasan ('' = biarkan di active)
  gatewayCwd: '',          // cwd thread gateway (kosong = bawaan host)
  gatewayWorktree: false,  // thread gateway di worktree baru
  gatewayFlags: [],        // flag ekstensi untuk thread gateway
  gatewayModel: '',        // model bawaan gateway (kosong = defaultModel)
  gatewayEffort: '',       // reasoning effort bawaan gateway (kosong = bawaan harness); low|medium|high|max
  gatewayContextWindow: 0, // context window bawaan untuk thread yang dibuat gateway (0 = bawaan River Pilot)
  gatewayMaxTokens: 0,     // batas token output bawaan (0 = tanpa batas)
  gatewayTimeoutSecs: 300, // batas tunggu balasan gateway
  gatewayApiKey: '',       // kunci Bearer gateway (kosong = tanpa auth; buat dengan `rp key new`)
  usageLog: true,          // catat pemakaian token tiap request ke `.rp/usage.jsonl`
});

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

export function loadConfig(env = process.env, platform = process.platform, overridePath = null) {
  const file = overridePath ? path.resolve(overridePath) : configPath(env, platform);
  const config = { ...DEFAULT_CONFIG };
  let warning = null;
  let exists = false;
  try {
    const raw = fs.readFileSync(file, 'utf8');
    exists = true;
    const data = JSON.parse(raw);
    if (data && typeof data === 'object' && !Array.isArray(data)) {
      for (const key of Object.keys(DEFAULT_CONFIG)) {
        if (key in data) config[key] = data[key];
      }
    }
  } catch (err) {
    if (err && err.code !== 'ENOENT') warning = `${file} tidak bisa dibaca (${err.message}); memakai bawaan`;
  }
  for (const key of Object.keys(DEFAULT_CONFIG)) {
    if (env[`RP_CONFIG_${key.replace(/[A-Z]/g, (c) => `_${c}`).toUpperCase()}`] !== undefined) {
      const raw = env[`RP_CONFIG_${key.replace(/[A-Z]/g, (c) => `_${c}`).toUpperCase()}`];
      config[key] = typeof DEFAULT_CONFIG[key] === 'number' ? Number(raw) : typeof DEFAULT_CONFIG[key] === 'boolean' ? /^(1|true|yes|on)$/i.test(raw) : raw;
    }
  }
  if (env.RP_EXE) config.exe = env.RP_EXE;
  return { config, path: file, exists, warning };
}

export function saveDefaultConfig({ force = false, env = process.env, platform = process.platform } = {}) {
  const file = configPath(env, platform);
  const existed = fs.existsSync(file);
  if (existed && !force) return { path: file, written: false, existed };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(DEFAULT_CONFIG, null, 2)}\n`, 'utf8');
  return { path: file, written: true, existed };
}

export function saveConfig(config, { env = process.env, platform = process.platform } = {}) {
  const file = configPath(env, platform);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`, 'utf8');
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

/** Set satu kunci di berkas config tanpa menghapus kunci lain. */
export function setConfigValue(key, value, { env = process.env, platform = process.platform, file = null } = {}) {
  const { data, path: target } = readConfigFile({ env, platform, file });
  data[key] = value;
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  return target;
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
