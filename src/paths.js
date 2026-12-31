import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function homeDir(env = process.env) {
  return env.HOME || env.USERPROFILE || os.homedir();
}

export function stateDir(env = process.env) {
  if (env.RP_STATE_DIR) return path.resolve(env.RP_STATE_DIR);
  return path.join(PROJECT_ROOT, '.rp');
}

export function statePath(name, env = process.env) {
  return path.join(stateDir(env), name);
}

export function configPath(env = process.env, platform = process.platform) {
  void platform;
  if (env.RP_CONFIG) return path.resolve(env.RP_CONFIG);
  return statePath('config.json', env);
}

export function riverConfigPath(env = process.env, platform = process.platform) {
  if (platform === 'win32') {
    const base = env.APPDATA || path.join(homeDir(env), 'AppData', 'Roaming');
    return path.join(base, 'river-pilot', 'config.toml');
  }
  const base = env.XDG_CONFIG_HOME || path.join(homeDir(env), '.config');
  return path.join(base, 'river-pilot', 'config.toml');
}
