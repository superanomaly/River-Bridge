import { EXIT, ExecutableNotFoundError } from './errors.js';
import { DEFAULT_CONFIG, findExe, loadConfig } from './config.js';
import { runProcess } from './proc.js';

const TERMINATOR = '--';
const CONFIG_KEYS = Object.keys(DEFAULT_CONFIG);

function parseJson(text) {
  if (typeof text !== 'string' || !text.trim()) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function looksLikeJson(text) {
  const trimmed = String(text ?? '').trim();
  return trimmed.startsWith('{') || trimmed.startsWith('[');
}

function insertBeforeTerminator(list, ...extra) {
  const out = [...list];
  const index = out.indexOf(TERMINATOR);
  if (index === -1) out.push(...extra);
  else out.splice(index, 0, ...extra);
  return out;
}

function hasFlagBeforeTerminator(list, flag) {
  const index = list.indexOf(TERMINATOR);
  const head = index === -1 ? list : list.slice(0, index);
  return head.includes(flag);
}

function missingExecutableResult() {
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

export class RiverPilot {
  constructor(options = {}) {
    this.env = options.env ?? process.env;
    this.platform = options.platform ?? process.platform;

    let config = { ...DEFAULT_CONFIG };
    let configWarning = null;
    let configFile = null;
    let configExists = false;
    if (options.config) {
      for (const key of CONFIG_KEYS) {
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

  async run(args, { timeoutSecs, timeoutMs, input, json = true } = {}) {
    if (!this.exe) return missingExecutableResult();
    const limitMs = this._limitMs({ timeoutSecs, timeoutMs });
    const res = await this._runner(this.exe, args, {
      input,
      timeoutMs: limitMs > 0 ? limitMs : undefined,
      env: this.env,
      maxOutputBytes: this.maxOutputBytes,
    });
    return {
      code: res.code,
      signal: res.signal ?? null,
      stdout: res.stdout ?? '',
      stderr: res.stderr ?? '',
      json: json ? parseJson(res.stdout) : null,
      ok: res.code === 0,
      timedOut: Boolean(res.timedOut),
      truncated: Boolean(res.truncated),
    };
  }

  _limitMs({ timeoutSecs, timeoutMs }) {
    if (timeoutMs !== undefined && timeoutMs !== null) return timeoutMs;
    if (timeoutSecs === undefined || timeoutSecs === null) return 0;
    return Math.max(1, Number(timeoutSecs)) * 1000;
  }

  _withTarget(args) {
    const list = [...args];
    if (!this.target || hasFlagBeforeTerminator(list, '--target') || list[0] === 'daemon') return list;
    return insertBeforeTerminator(list, '--target', this.target);
  }

  async cli(args, { json = true, timeoutSecs, timeoutMs, input } = {}) {
    let list = this._withTarget(args);
    if (json && !hasFlagBeforeTerminator(list, '--json')) list = insertBeforeTerminator(list, '--json');
    return this.run(['cli', ...list], { timeoutSecs, timeoutMs, input, json });
  }

  async daemon(args, { timeoutSecs = 20 } = {}) {
    const res = await this.run(['daemon', ...args], { timeoutSecs });
    if (!res.json && looksLikeJson(res.stdout)) res.json = parseJson(res.stdout);
    return res;
  }
}

export { EXIT, ExecutableNotFoundError };
