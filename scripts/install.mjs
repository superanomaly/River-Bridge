#!/usr/bin/env node
// Menambahkan folder bin RiverCLIAPI ke PATH pengguna — Windows, Linux, dan macOS.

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

function log(msg) {
  process.stdout.write(`${msg}\n`);
}

function windowsPath() {
  // Baca PATH User langsung dari registry agar tidak bergantung shell.
  try {
    const out = execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', '[Environment]::GetEnvironmentVariable("Path","User")'], { encoding: 'utf8' });
    return out.trim();
  } catch {
    return process.env.Path ?? '';
  }
}

function installWindows() {
  const cur = windowsPath();
  const parts = cur.split(';').map((s) => s.trim()).filter(Boolean);
  const already = parts.some((p) => p.toLowerCase() === BIN.toLowerCase());
  if (already) {
    log(`✓ sudah ada di PATH (User): ${BIN}`);
    return 0;
  }
  const next = [...parts, BIN].join(';');
  try {
    execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', `[Environment]::SetEnvironmentVariable("Path", ${JSON.stringify(next)}, "User")`], { encoding: 'utf8' });
    log(`✓ ditambahkan ke PATH (User): ${BIN}`);
    log('  Tutup dan buka lagi terminal Anda, lalu jalankan: rp doctor');
    return 0;
  } catch (e) {
    log(`✗ gagal menulis PATH User: ${e.message}`);
    log(`  Tambahkan manual folder ini ke PATH: ${BIN}`);
    return 1;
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
    /* opsional */
  }
  try {
    if (fs.existsSync(link) || fs.lstatSync(link).isSymbolicLink?.()) fs.rmSync(link, { force: true });
  } catch {
    /* tidak ada */
  }
  try {
    fs.symlinkSync(source, link);
    log(`✓ symlink: ${link} → ${source}`);
  } catch (e) {
    // fallback: salin pembungkus kecil
    fs.writeFileSync(link, `#!/bin/sh\nexec node "${path.join(BIN, 'rp.js')}" "$@"\n`, { mode: 0o755 });
    log(`✓ ditulis: ${link} (fallback tanpa symlink)`);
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
