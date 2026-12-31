import fs from 'node:fs';
import path from 'node:path';
import { homeDir } from './paths.js';

function isFile(candidate) {
  if (!candidate) return false;
  try {
    return fs.statSync(candidate).isFile();
  } catch (error) {
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return false;
    throw error;
  }
}

function pathDirs(env) {
  const raw = env.PATH ?? env.Path ?? '';
  return String(raw)
    .split(path.delimiter)
    .map((dir) => dir.replace(/^"+|"+$/g, '').trim())
    .filter(Boolean);
}

function installLocations(env, platform) {
  if (platform === 'win32') {
    const bases = [env.LOCALAPPDATA, env.ProgramFiles, env['ProgramFiles(x86)'], env.ProgramData];
    return bases.filter(Boolean).map((base) => path.join(base, 'River Pilot', 'river-pilot.exe'));
  }
  const home = homeDir(env);
  return [
    path.join(home, '.local', 'bin', 'river-pilot'),
    path.join(home, '.local', 'share', 'river-pilot', 'daemon', 'current', 'river-pilot-daemon'),
    '/usr/local/bin/river-pilot',
    '/usr/bin/river-pilot',
    '/opt/river-pilot/river-pilot',
  ];
}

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
  candidates.push(...installLocations(env, platform));

  return candidates.find(isFile) ?? null;
}
