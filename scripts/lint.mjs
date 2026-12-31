import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findComments } from './lib/js-comments.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SKIP_DIRS = new Set(['node_modules', '.git', '.rp', 'dist', 'coverage']);
const SOURCE_EXTENSIONS = /\.(js|mjs)$/;
const IMPORT_PATTERN = /(?:^|\n)\s*(?:import|export)\s[^;\n]*?from\s*['"]([^'"]+)['"]/g;
const SIDE_EFFECT_IMPORT_PATTERN = /(?:^|\n)\s*import\s*['"]([^'"]+)['"]/g;
const FORBIDDEN_IN_SRC = /(^|\n)\s*console\.(log|info|warn|error)\s*\(/;
const GATEWAY_FORBIDDEN_IMPORTS = [/from\s+['"][^'"]*\/cli\//, /from\s+['"][^'"]*\/(client|harness)\.js['"]/];
const LAYER_RULES = [
  { dir: 'src/gateway', patterns: GATEWAY_FORBIDDEN_IMPORTS, message: 'gateway tidak boleh bergantung pada CLI/client/harness (DIP: harness disuntik)' },
  { dir: 'src', patterns: [/from\s+['"][^'"]*(scripts|bin|tests)\//], message: 'src tidak boleh mengimpor scripts/bin/tests' },
];

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (SOURCE_EXTENSIONS.test(entry.name)) out.push(full);
  }
  return out;
}

function rel(file) {
  return path.relative(ROOT, file).replace(/\\/g, '/');
}

function lineOf(source, index) {
  return source.slice(0, index).split('\n').length;
}

function checkSyntax(file) {
  const result = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
  if (result.status === 0) return null;
  return { file: rel(file), rule: 'syntax', detail: (result.stderr || '').trim().split('\n').slice(0, 4).join(' | ') };
}

function checkComments(file, source) {
  return findComments(source).map((comment) => ({
    file: rel(file),
    line: comment.line,
    column: comment.column,
    rule: 'no-comments',
    detail: `komentar ${comment.kind} tidak diizinkan`,
  }));
}

function checkWhitespace(file, source) {
  const issues = [];
  const lines = source.split('\n');
  lines.forEach((line, index) => {
    if (/[ \t]+$/.test(line)) issues.push({ file: rel(file), line: index + 1, rule: 'no-trailing-whitespace', detail: 'spasi di akhir baris' });
    if (line.includes('\t')) issues.push({ file: rel(file), line: index + 1, rule: 'no-tabs', detail: 'tab tidak diizinkan' });
    if (line.endsWith('\r')) issues.push({ file: rel(file), line: index + 1, rule: 'lf-only', detail: 'akhiran baris harus LF' });
  });
  if (!source.endsWith('\n')) issues.push({ file: rel(file), line: lines.length, rule: 'final-newline', detail: 'berkas harus diakhiri baris baru' });
  if (/\n\n\n/.test(source)) issues.push({ file: rel(file), line: 1, rule: 'max-blank-lines', detail: 'maksimal satu baris kosong berurutan' });
  return issues;
}

function checkSourceRules(file, source) {
  const issues = [];
  const relative = rel(file);
  const consoleUse = FORBIDDEN_IN_SRC.exec(source);
  if (relative.startsWith('src/') && consoleUse) {
    issues.push({ file: relative, line: lineOf(source, consoleUse.index), rule: 'no-console-in-src', detail: 'src harus memakai out/stream, bukan console.*' });
  }
  for (const layer of LAYER_RULES.filter((rule) => relative.startsWith(`${rule.dir}/`))) {
    for (const pattern of layer.patterns) {
      const match = pattern.exec(source);
      if (match) issues.push({ file: relative, line: lineOf(source, match.index), rule: 'layer-boundary', detail: layer.message });
    }
  }
  return issues;
}

function importTargets(file, source) {
  const targets = [];
  const collect = (pattern) => {
    pattern.lastIndex = 0;
    let match;
    while ((match = pattern.exec(source)) !== null) {
      const specifier = match[1];
      if (!specifier.startsWith('.')) continue;
      const resolved = path.resolve(path.dirname(file), specifier);
      if (fs.existsSync(resolved) && fs.statSync(resolved).isFile()) targets.push(resolved);
    }
  };
  collect(IMPORT_PATTERN);
  collect(SIDE_EFFECT_IMPORT_PATTERN);
  return targets;
}

function findCycle(graph) {
  const state = new Map();
  const stack = [];
  const visit = (node) => {
    state.set(node, 'visiting');
    stack.push(node);
    for (const next of graph.get(node) ?? []) {
      if (state.get(next) === 'visiting') {
        const cycle = stack.slice(stack.indexOf(next)).concat(next).map(rel);
        return cycle;
      }
      if (!state.has(next)) {
        const found = visit(next);
        if (found) return found;
      }
    }
    stack.pop();
    state.set(node, 'done');
    return null;
  };
  for (const node of graph.keys()) {
    if (state.has(node)) continue;
    const found = visit(node);
    if (found) return found;
  }
  return null;
}

export function lint() {
  const files = walk(ROOT).sort();
  const issues = [];
  const graph = new Map();
  for (const file of files) {
    const source = fs.readFileSync(file, 'utf8');
    const syntax = checkSyntax(file);
    if (syntax) issues.push(syntax);
    issues.push(...checkComments(file, source));
    issues.push(...checkWhitespace(file, source));
    issues.push(...checkSourceRules(file, source));
    graph.set(file, importTargets(file, source));
  }
  const cycle = findCycle(graph);
  if (cycle) issues.push({ file: cycle[0], line: 1, rule: 'no-circular-imports', detail: cycle.join(' -> ') });
  return { files: files.length, issues };
}

function main() {
  const { files, issues } = lint();
  if (issues.length === 0) {
    process.stdout.write(`lint: ${files} berkas lolos (sintaks, tanpa komentar, gaya, batas modul, tanpa impor melingkar)\n`);
    return;
  }
  for (const issue of issues) {
    process.stdout.write(`${issue.file}:${issue.line ?? 1}${issue.column ? `:${issue.column}` : ''}  ${issue.rule}  ${issue.detail}\n`);
  }
  process.stdout.write(`lint: ${issues.length} masalah di ${files} berkas\n`);
  process.exitCode = 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
