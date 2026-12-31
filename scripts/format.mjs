import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SKIP_DIRS = new Set(['node_modules', '.git', '.rp', 'dist', 'coverage']);
const SOURCE_EXTENSIONS = /\.(js|mjs|json|md|yml)$/;

export function normalizeText(source) {
  let text = source.replace(/\r\n?/g, '\n');
  text = text
    .split('\n')
    .map((line) => line.replace(/[ \t]+$/, ''))
    .join('\n');
  text = text.replace(/^\n+/, '');
  text = text.replace(/\n{3,}/g, '\n\n');
  if (text && !text.endsWith('\n')) text += '\n';
  return text;
}

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (SOURCE_EXTENSIONS.test(entry.name)) out.push(full);
  }
  return out;
}

function main() {
  const checkOnly = process.argv.includes('--check');
  const files = walk(ROOT).sort();
  const changed = [];
  for (const file of files) {
    const before = fs.readFileSync(file, 'utf8');
    const after = normalizeText(before);
    if (after === before) continue;
    changed.push(path.relative(ROOT, file));
    if (!checkOnly) fs.writeFileSync(file, after, 'utf8');
  }
  if (checkOnly) {
    for (const file of changed) process.stdout.write(`needs formatting: ${file}\n`);
    process.stdout.write(changed.length ? `format --check: ${changed.length} files not formatted\n` : `format --check: ${files.length} files formatted\n`);
    process.exitCode = changed.length ? 1 : 0;
    return;
  }
  process.stdout.write(`format: ${changed.length} of ${files.length} files formatted\n`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
