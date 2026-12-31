import fs from 'node:fs';
import path from 'node:path';
import { PROJECT_ROOT, configPath, riverConfigPath, stateDir, statePath } from './paths.js';
import { findExe } from './exe.js';
import { readRiverConfigSummary } from './river-config.js';

export { PROJECT_ROOT, configPath, riverConfigPath, stateDir, statePath, findExe, readRiverConfigSummary };

const FILE_MODE = 0o600;
const ENV_PREFIX = 'RP_CONFIG_';
const MASK_VISIBLE_PREFIX = 10;
const MASK_VISIBLE_SUFFIX = 4;
const MASK_SHORT_LIMIT = 10;

export const CONFIG_SCHEMA = Object.freeze({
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
  gatewayStreamPollMs: { type: 'number', min: 0, max: 5000 },
  usageLog: { type: 'boolean' },
});

export const DEFAULT_CONFIG = Object.freeze({
  exe: '',
  timeoutSecs: 600,
  color: 'auto',
  lastMessages: 3,
  eventCount: 8,
  defaultModel: '',
  defaultEffort: '',
  gatewayPort: 8787,
  gatewayHost: '127.0.0.1',
  gatewayThread: 'OpenAI Gateway',
  gatewayThreadMode: 'per-request',
  gatewayThreadPlacement: 'backlog',
  gatewayCwd: '',
  gatewayAllowedCwds: [],
  gatewayWorktree: false,
  gatewayFlags: [],
  gatewayAllowOverrides: false,
  gatewayAllowExternalThreads: false,
  gatewayModel: '',
  gatewayEffort: '',
  gatewayContextWindow: 0,
  gatewayMaxTokens: 0,
  gatewayTimeoutSecs: 300,
  gatewayApiKey: '',
  gatewayAllowedOrigins: [],
  gatewayAllowedHosts: [],
  gatewayRateLimitPerMin: 120,
  gatewayMaxConcurrent: 64,
  gatewayStreamPollMs: 250,
  usageLog: true,
});

export const SECRET_KEYS = Object.freeze(['gatewayApiKey']);

function envKeyFor(key) {
  return `${ENV_PREFIX}${key.replace(/[A-Z]/g, (char) => `_${char}`).toUpperCase()}`;
}

function coerceEnvValue(raw, sample) {
  if (typeof sample === 'number') {
    const amount = Number(raw);
    return Number.isFinite(amount) ? amount : raw;
  }
  if (typeof sample === 'boolean') {
    if (/^(1|true|yes|on)$/i.test(raw)) return true;
    if (/^(0|false|no|off)$/i.test(raw)) return false;
    return null;
  }
  if (Array.isArray(sample)) return String(raw).split(',').map((part) => part.trim()).filter(Boolean);
  return raw;
}

export function validateValue(key, value) {
  const rule = CONFIG_SCHEMA[key];
  if (!rule) return { ok: true, value };
  if (rule.type === 'string') {
    if (typeof value !== 'string') return { ok: false, reason: 'harus string' };
    if (rule.oneOf && !rule.oneOf.includes(value)) return { ok: false, reason: `harus salah satu dari: ${rule.oneOf.join(', ')}` };
    return { ok: true, value };
  }
  if (rule.type === 'number') {
    const amount = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
    if (typeof amount !== 'number' || !Number.isFinite(amount)) return { ok: false, reason: 'harus angka' };
    const integer = Math.trunc(amount);
    if (rule.min !== undefined && integer < rule.min) return { ok: false, reason: `minimal ${rule.min}` };
    if (rule.max !== undefined && integer > rule.max) return { ok: false, reason: `maksimal ${rule.max}` };
    return { ok: true, value: integer };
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
    if (Array.isArray(value) && value.every((item) => typeof item === 'string')) return { ok: true, value };
    return { ok: false, reason: 'harus array string' };
  }
  return { ok: true, value };
}

export function validateConfig(data, { base = DEFAULT_CONFIG } = {}) {
  const config = { ...DEFAULT_CONFIG, ...(base && typeof base === 'object' ? base : {}) };
  const warnings = [];
  if (!data || typeof data !== 'object' || Array.isArray(data)) return { config, warnings };
  for (const key of Object.keys(DEFAULT_CONFIG)) {
    if (!(key in data)) continue;
    const result = validateValue(key, data[key]);
    if (result.ok) config[key] = result.value;
    else warnings.push(`config.${key}: ${result.reason} (memakai bawaan)`);
  }
  for (const key of Object.keys(data)) {
    if (!(key in DEFAULT_CONFIG)) warnings.push(`config.${key}: kunci tidak dikenal (diabaikan)`);
  }
  return { config, warnings };
}

function readConfigData(file, warnings) {
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT') return { exists: false, data: null };
    warnings.push(`${file} tidak bisa dibaca (${error.message}); memakai bawaan`);
    return { exists: false, data: null };
  }
  try {
    return { exists: true, data: JSON.parse(raw) };
  } catch (error) {
    warnings.push(`${file} bukan JSON valid (${error.message}); memakai bawaan`);
    return { exists: true, data: null };
  }
}

export function loadConfig(env = process.env, _platform = process.platform, overridePath = null) {
  const file = overridePath ? path.resolve(overridePath) : configPath(env);
  const warnings = [];
  const { exists, data } = readConfigData(file, warnings);
  const result = validateConfig(data);
  const config = result.config;
  warnings.push(...result.warnings);
  for (const key of Object.keys(DEFAULT_CONFIG)) {
    const envKey = envKeyFor(key);
    if (env[envKey] === undefined) continue;
    const checked = validateValue(key, coerceEnvValue(env[envKey], DEFAULT_CONFIG[key]));
    if (checked.ok) config[key] = checked.value;
    else warnings.push(`${envKey}: ${checked.reason} (diabaikan)`);
  }
  if (env.RP_EXE) config.exe = env.RP_EXE;
  return { config, path: file, exists, warning: warnings.length ? warnings.join('; ') : null, warnings };
}

export function writeFileAtomic(file, text, { mode = FILE_MODE } = {}) {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `.${path.basename(file)}.${process.pid}.${Date.now()}.tmp`);
  try {
    fs.writeFileSync(tmp, text, { encoding: 'utf8', mode });
    if (process.platform !== 'win32') fs.chmodSync(tmp, mode);
    fs.renameSync(tmp, file);
  } catch (error) {
    fs.rmSync(tmp, { force: true });
    throw error;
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

export function readConfigFile({ env = process.env, platform = process.platform, file = null } = {}) {
  const target = file ? path.resolve(file) : configPath(env, platform);
  let raw;
  try {
    raw = fs.readFileSync(target, 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT') return { data: {}, path: target };
    throw error;
  }
  let data;
  try {
    data = JSON.parse(raw);
  } catch (error) {
    throw new Error(`${target} bukan JSON valid: ${error.message}`);
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error(`${target} harus berupa objek JSON`);
  return { data, path: target };
}

export function setConfigValue(key, value, { env = process.env, platform = process.platform, file = null } = {}) {
  const { data, path: target } = readConfigFile({ env, platform, file });
  const checked = validateValue(key, value);
  if (!checked.ok) throw new Error(`config.${key}: ${checked.reason}`);
  data[key] = checked.value;
  writeFileAtomic(target, `${JSON.stringify(data, null, 2)}\n`);
  return target;
}

export function unsetConfigValue(key, { env = process.env, platform = process.platform, file = null } = {}) {
  const { data, path: target } = readConfigFile({ env, platform, file });
  delete data[key];
  writeFileAtomic(target, `${JSON.stringify(data, null, 2)}\n`);
  return target;
}

export function maskSecret(value, { reveal = false } = {}) {
  const text = String(value ?? '');
  if (!text) return '';
  if (reveal) return text;
  if (text.length <= MASK_SHORT_LIMIT) return `${text.slice(0, 2)}…`;
  return `${text.slice(0, MASK_VISIBLE_PREFIX)}…${text.slice(-MASK_VISIBLE_SUFFIX)}`;
}
