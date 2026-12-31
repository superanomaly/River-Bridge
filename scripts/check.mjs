#!/usr/bin/env node
// Pemeriksaan sintaks untuk semua berkas JS/MJS proyek (pengganti lint tanpa dependensi).
// Pemakaian: node scripts/check.mjs   → kode keluar 0 bila semua lolos.

import { readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = join(fileURLToPath(new URL('.', import.meta.url)), '..');
const skip = new Set(['.git', 'node_modules', '.rp']);

function collect(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (skip.has(name)) continue;
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) collect(full, out);
    else if (/\.(mjs|js)$/.test(name)) out.push(full);
  }
  return out;
}

const files = collect(root);
let failed = 0;
for (const file of files) {
  const rel = relative(root, file);
  const res = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
  if (res.status !== 0) {
    failed++;
    console.error(`✖ ${rel}\n${res.stderr.trim()}`);
  } else {
    console.log(`✔ ${rel}`);
  }
}
if (failed) {
  console.error(`\n${failed} berkas gagal pemeriksaan sintaks.`);
  process.exit(1);
}
console.log(`\n${files.length} berkas lolos.`);
