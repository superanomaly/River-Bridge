#!/usr/bin/env node

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const BIN = path.join(ROOT, 'bin');
const platform = process.platform;
const stamp = new Date().toISOString().replace(/[:.]/g, '-');

function log(msg) {
  process.stdout.write(`${msg}\n`);
}

function readWindowsUserPath() {
  try {
    const out = execFileSync(
      'powershell',
      ['-NoProfile', '-NonInteractive', '-Command', '[Environment]::GetEnvironmentVariable("Path","User")'],
      { encoding: 'utf8' },
    );
    return out.trim();
  } catch {
    return process.env.Path ?? '';
  }
}

function writeWindowsUserPath(next) {
  execFileSync(
    'powershell',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      "[Environment]::SetEnvironmentVariable('Path', $env:RP_NEW_PATH, 'User')",
    ],
    { encoding: 'utf8', env: { ...process.env, RP_NEW_PATH: next } },
  );
}

function installWindows() {
  const cur = readWindowsUserPath();
  const parts = cur.split(';').map((s) => s.trim()).filter(Boolean);
  const already = parts.some((p) => p.toLowerCase() === BIN.toLowerCase());
  if (already) {
    log(`[ok] sudah ada di PATH (User): ${BIN}`);
    return 0;
  }
  const next = [...parts, BIN].join(';');
  try {
    writeWindowsUserPath(next);
    log(`[ok] ditambahkan ke PATH (User): ${BIN}`);
    log('  Tutup dan buka lagi terminal Anda, lalu jalankan: rp doctor');
    return 0;
  } catch (e) {
    log(`[!] gagal menulis PATH User: ${e.message}`);
    log(`  Tambahkan manual folder ini ke PATH: ${BIN}`);
    return 1;
  }
}

function shellQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

function backupIfExists(file) {
  try {
    if (!fs.existsSync(file) && !fs.lstatSync(file).isSymbolicLink?.()) return null;
    const backup = `${file}.bak-${stamp}`;
    fs.copyFileSync(file, backup);
    return backup;
  } catch {
    return null;
  }
}

function installUnix() {
  const home = process.env.HOME || os.homedir();
  const target = path.join(home, '.local', 'bin');
  fs.mkdirSync(target, { recursive: true });
  const link = path.join(target, 'rp');
  const source = path.join(BIN, 'rp');
  try {
    fs.chmodSync(source, 0o755);
  } catch {
  }
  const backup = backupIfExists(link);
  if (backup) log(`[i] cadangan berkas lama: ${backup}`);
  try {
    if (fs.existsSync(link) || fs.lstatSync(link).isSymbolicLink?.()) fs.lstatSync(link).isSymbolicLink() ? fs.unlinkSync(link) : fs.rmSync(link, { force: true });
  } catch {
  }
  try {
    fs.symlinkSync(source, link);
    log(`[ok] symlink: ${link} -> ${source}`);
  } catch (e) {
    const wrapper = `#!/bin/sh\nexec node ${shellQuote(path.join(BIN, 'rp.js'))} "$@"\n`;
    fs.writeFileSync(link, wrapper, { mode: 0o755 });
    log(`[ok] ditulis: ${link} (fallback tanpa symlink)`);
  }
  const p = process.env.PATH ?? '';
  if (!p.split(path.delimiter).includes(target)) {
    log(`! ${target} belum ada di PATH shell Anda. Tambahkan ke ~/.bashrc atau ~/.zshrc:`);
    log('    export PATH="$HOME/.local/bin:$PATH"');
  }
  log('  Tutup dan buka lagi terminal, lalu jalankan: rp doctor');
  return 0;
}

const code = platform === 'win32' ? installWindows() : installUnix();
process.exitCode = code;
