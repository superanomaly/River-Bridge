// Klien RiverPilot: pembungkus tipis `river-pilot ... --json` dengan kode keluar yang konsisten.

import { EXIT, ExecutableNotFoundError } from './errors.js';
import { DEFAULT_CONFIG, findExe, loadConfig } from './config.js';
import { runProcess } from './proc.js';

function parseJson(text) {
  if (typeof text !== 'string' || !text.trim()) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function looksLikeJson(text) {
  const t = String(text ?? '').trim();
  return t.startsWith('{') || t.startsWith('[');
}

/** Sisipkan `extra` sebelum terminator `--` pertama (agar tidak menembus argumen anak). */
function insertBeforeTerminator(list, ...extra) {
  const out = [...list];
  const idx = out.indexOf('--');
  if (idx === -1) out.push(...extra);
  else out.splice(idx, 0, ...extra);
  return out;
}

/** Flag milik rp sendiri hanya dicari sebelum terminator `--`; setelah `--` itu milik perintah anak. */
function hasFlagBeforeTerminator(list, flag) {
  const idx = list.indexOf('--');
  const head = idx === -1 ? list : list.slice(0, idx);
  return head.includes(flag);
}

export class RiverPilot {
  /**
   * @param {object} [options]
   * @param {string} [options.exe]            path executable; kosong = deteksi otomatis
   * @param {object} [options.config]         config yang dipakai langsung (tanpa membaca berkas)
   * @param {boolean} [options.readConfig]    baca config di folder kerja `.rp/config.json` (bawaan true bila config tak diberi)
   * @param {object} [options.env]            environment untuk pencarian exe & proses anak
   * @param {string} [options.platform]       'win32' | 'linux' | 'darwin' (untuk pengujian)
   * @param {string} [options.target]         nilai --target untuk perintah cli
   * @param {Function} [options.runner]       pengganti runProcess (untuk pengujian)
   * @param {number} [options.maxOutputBytes] batas tampungan stdout/stderr per stream
   */
  constructor(options = {}) {
    this.env = options.env ?? process.env;
    this.platform = options.platform ?? process.platform;

    let config = { ...DEFAULT_CONFIG };
    let configWarning = null;
    let configFile = null;
    let configExists = false;
    if (options.config) {
      for (const key of Object.keys(DEFAULT_CONFIG)) {
        if (key in options.config) config[key] = options.config[key];
      }
      configFile = options.configPath ?? null;
    } else if (options.readConfig !== false) {
      const loaded = loadConfig(this.env, this.platform, options.configFile ?? null);
      config = loaded.config;
      configWarning = loaded.warning;
      configFile = loaded.path;
      configExists = loaded.exists;
    }

    this.config = config;
    this.configWarning = configWarning;
    this.configFile = configFile;
    this.configExists = configExists;
    this.exe = options.exe || findExe({ config, env: this.env, platform: this.platform });
    this.target = options.target ?? this.env.RP_TARGET ?? '';
    this._runner = options.runner ?? runProcess;
    this.maxOutputBytes = options.maxOutputBytes;
    this.defaultTimeoutSecs = Number(config.timeoutSecs) > 0 ? Number(config.timeoutSecs) : DEFAULT_CONFIG.timeoutSecs;
  }

  get available() {
    return Boolean(this.exe);
  }

  /** Jalankan `river-pilot <args...>` mentah. */
  async run(args, { timeoutSecs, timeoutMs, input, json = true } = {}) {
    if (!this.exe) {
      return {
        code: EXIT.UNREACHABLE,
        signal: null,
        stdout: '',
        stderr: 'river-pilot.exe tidak ditemukan. Pasang River Pilot atau set RP_EXE / kunci "exe" di config.',
        json: null,
        ok: false,
        timedOut: false,
        truncated: false,
      };
    }
    const limitMs = timeoutMs ?? (timeoutSecs !== undefined && timeoutSecs !== null ? Math.max(1, Number(timeoutSecs)) * 1000 : 0);
    const res = await this._runner(this.exe, args, {
      input,
      timeoutMs: limitMs > 0 ? limitMs : undefined,
      env: this.env,
      maxOutputBytes: this.maxOutputBytes,
    });
    const payload = json ? parseJson(res.stdout) : null;
    return {
      code: res.code,
      signal: res.signal ?? null,
      stdout: res.stdout ?? '',
      stderr: res.stderr ?? '',
      json: payload,
      ok: res.code === 0,
      timedOut: Boolean(res.timedOut),
      truncated: Boolean(res.truncated),
    };
  }

  _withTarget(args) {
    const list = [...args];
    if (this.target && !hasFlagBeforeTerminator(list, '--target') && list[0] !== 'daemon') {
      return insertBeforeTerminator(list, '--target', this.target);
    }
    return list;
  }

  /** Jalankan `river-pilot cli <args...> [--json]`. `--json`/`--target` disisipkan sebelum `--`. */
  async cli(args, { json = true, timeoutSecs, timeoutMs, input } = {}) {
    let list = this._withTarget(args);
    if (json && !hasFlagBeforeTerminator(list, '--json')) list = insertBeforeTerminator(list, '--json');
    return this.run(['cli', ...list], { timeoutSecs, timeoutMs, input, json });
  }

  /** Jalankan `river-pilot daemon <args...>` (tidak menerima --target). */
  async daemon(args, { timeoutSecs = 20 } = {}) {
    const res = await this.run(['daemon', ...args], { timeoutSecs });
    // `daemon status` mencetak JSON tanpa flag --json.
    if (!res.json && looksLikeJson(res.stdout)) res.json = parseJson(res.stdout);
    return res;
  }
}

export { EXIT, ExecutableNotFoundError };
