#!/usr/bin/env node
// rp — CLI profesional untuk River Pilot (Windows, Linux, macOS).

import process from 'node:process';
import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import { RiverPilot, EXIT } from '../src/client.js';
import { Harness, HARNESS_MAP } from '../src/harness.js';
import { DEFAULT_CONFIG, configPath, statePath, loadConfig, saveDefaultConfig, setConfigValue, unsetConfigValue, maskSecret, SECRET_KEYS, readRiverConfigSummary, riverConfigPath } from '../src/config.js';
import { UsageError } from '../src/errors.js';
import { createInk, clip, fmtRelative, fmtTime, pick, asText, toAscii, preferAscii } from '../src/format.js';
import * as views from '../src/views.js';
import { createGatewayServer, UsageLog } from '../src/gateway.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const VERSION = (() => {
  try {
    return JSON.parse(readFileSync(path.join(HERE, '..', 'package.json'), 'utf8')).version;
  } catch {
    return '0.0.0';
  }
})();

// ------------------------------------------------------------------ helpers -- //

function parseOpts(tokens, { flags = [], values = [], aliases = {} } = {}) {
  const out = { _: [] };
  for (let i = 0; i < tokens.length; i++) {
    let tok = tokens[i];
    if (tok === '--') {
      out._.push(...tokens.slice(i + 1));
      break;
    }
    if (tok === '-h') {
      out.help = true;
      continue;
    }
    if (tok.startsWith('--')) {
      let name = tok.slice(2);
      let val;
      const eq = name.indexOf('=');
      if (eq >= 0) {
        val = name.slice(eq + 1);
        name = name.slice(0, eq);
      }
      if (aliases[name]) name = aliases[name];
      if (flags.includes(name)) {
        out[name] = true;
        continue;
      }
      if (values.includes(name)) {
        if (val === undefined) val = tokens[++i];
        if (val === undefined) throw new UsageError(`opsi --${name} butuh nilai`);
        if (name in out) out[name] = [].concat(out[name], val);
        else out[name] = val;
        continue;
      }
      throw new UsageError(`opsi tidak dikenal: --${name}`);
    }
    if (tok.startsWith('-') && tok.length > 1 && !/^-\d/.test(tok)) {
      const short = tok.slice(1);
      const mapped = aliases[short];
      if (mapped && values.includes(mapped)) {
        const val = tokens[++i];
        if (val === undefined) throw new UsageError(`opsi -${short} butuh nilai`);
        out[mapped] = val;
        continue;
      }
      if (mapped && flags.includes(mapped)) {
        out[mapped] = true;
        continue;
      }
      throw new UsageError(`opsi tidak dikenal: -${short}`);
    }
    out._.push(tok);
  }
  return out;
}

function stringify(value) {
  if (typeof value === 'string') return value;
  if (value === undefined || value === null) return '';
  return JSON.stringify(value);
}

const HELP = `rp ${VERSION} — CLI & API River Pilot untuk Windows, Linux, macOS

Pakai: rp [opsi global] <perintah> [argumen...]

OPSI GLOBAL
  --json            cetak JSON mentah dari River Pilot
  --no-color        matikan warna
  --exe <path>      path river-pilot (bawaan: deteksi otomatis)
  --config <path>   berkas konfigurasi rp (bawaan: <folder kerja>/.rp/config.json)
  --target <nama>   pakai target ini dari ~/.config/river-pilot/cli.toml
  -h, --help        bantuan  ·  -v, --version  versi

PERCAKAPAN (Chief of Staff)
  say <pesan>                 kirim ke Chief of Staff, tunggu balasan (--no-wait, --timeout N, --thread T, --key K)
  last [-n N]                 pesan terakhir Chief of Staff (alias: chief)

THREAD
  threads                     daftar thread (--warp W --status S --placement P --unread --needs-human)  (alias: ls)
  show <thread> [-m N]        detail + pesan terakhir
  new <pesan|-> [--stdin | @file]  thread baru (--title --cwd --model --effort --worktree --branch --host --key --flag --wait)
  send <thread> <pesan|-> [--stdin | @file]  kirim pesan (--steer --wait --key)
  wait <thread> <request>     tunggu balasan request (--timeout N)
  stop <thread>               hentikan turn yang berjalan
  move <thread> [active|backlog|retired] [--warp W]
  rename <thread> <judul>
  flag <thread> <flag> [--off]
  transcript <thread> [--before N] [--limit N]

MODEL, REASONING, TOOL CALL
  models                      daftar model + level effort (reasoning) yang diizinkan
  model-route                 rute model aktif (provider, endpoint, api, akun)
  model <thread> [--model M] [--effort E] [--context-window N]   atur model, reasoning effort, context window
  effort <thread> <level>     atur reasoning effort saja
  approve-request <thread> [--request ID] [--deny]   izinkan/tolak permintaan tool call
  cancel-tool <thread> --call ID                     batalkan tool call
  kill <thread> [--with-tools]                       hentikan thread (+ tool-nya)

KEPUTUSAN MANUSIA (Needs you)
  needs                       yang menunggu Anda
  answer <thread> [--question ID] [--text T] [--choose O ...] [--skip] [--answers JSON]
  approve <thread> [--approval ID] [--deny]

RUNTIME & AKUN
  status                      ringkasan runtime (daemon + host + thread + chief)
  runtime                     daemon status + host + model + akun
  daemon <status|...>         teruskan ke \`river-pilot daemon\`
  hosts                       host sendiri + host tertaut
  targets                     target cli.toml yang dikonfigurasi
  target <add|remove> ...     kelola target
  search <kata>               cari transkrip semua thread
  context <thread>            skill & dokumen yang dimuat thread
  history <thread>            jumlah pesan transkrip
  waiting <thread>            antrean & permintaan tertunda
  board [--events N] [--limit N]   Status Board
  warps                       daftar warp + jumlah thread

LANTAI RENDAH (sama persis dengan harness)
  act <nama> k=v k:=json ...   act apa pun yang dilakukan jendela
  workflow <op> [--thread T] k=v ...  operasi workflow
  backend <metode> k=v ...     metode backend apa pun
  call <json|->                panggilan sesi mentah (transcript_page, ...)
  exec [--host H] [--stdin] -- <perintah...>   jalankan perintah di host
  raw <args...>                teruskan langsung ke \`river-pilot cli\`
  skill [--memory]             cetak skill panduan CLI  ·  setup <dest>  skrip pemasangan remote

UTILITAS
  doctor                      cek exe, config, daemon, Chief of Staff, model
  config [show|path|init|set|unset]   kelola konfigurasi rp (show: rahasia disensor; --reveal untuk lengkap)
  key [show] [--reveal]       lihat kunci API gateway (sumber: env GATEWAY_API_KEY atau config gatewayApiKey)
  key new [--reveal]          buat kunci acak sk-rp-… dan simpan ke config rp (ditampilkan tersensor)
  key set <kunci>             simpan kunci pilihan Anda  ·  key clear  hapus kunci
  api                         peta padanan tool harness → perintah rp → metode API
  serve [--port 8787] [--host 127.0.0.1] [--key K] [--gen-key] [--no-auth] [--thread T] [--cwd D] [--timeout N]
                              jalankan gateway OpenAI-compatible (/v1/chat/completions, /v1/completions, /v1/responses, /v1/models,
                              /v1/threads, /v1/usage, /health). Kunci wajib (config gatewayApiKey / GATEWAY_API_KEY / --key / --gen-key);
                              --no-auth eksplisit hanya untuk loopback; --host non-loopback tanpa kunci ditolak.
  usage [--limit N] [--json]  catatan pemakaian token gateway (.rp/usage.jsonl) + ringkasan per model/user

Kode keluar sama dengan CLI River Pilot: 0 selesai · 1 gagal · 2 butuh Anda · 3 masih jalan · 64 pemakaian · 69 tak terjangkau · 70 ditolak.
`;

function makeOptions(argv) {
  const opts = { json: false, color: undefined };
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    const tok = argv[i];
    if (tok === '--') {
      // M-9: setelah `--` semua argumen milik perintah (tidak ada flag global yang dicuri).
      rest.push(...argv.slice(i));
      break;
    }
    if (tok === '--json') {
      opts.json = true;
      continue;
    }
    if (tok === '--no-color') {
      opts.color = false;
      continue;
    }
    if (tok === '--color') {
      opts.color = true;
      continue;
    }
    if (tok === '--exe' || tok === '--config' || tok === '--target') {
      const value = argv[++i];
      if (value === undefined) throw new UsageError(`${tok} butuh nilai`);
      opts[tok.slice(2)] = value;
      continue;
    }
    if (tok.startsWith('--exe=') || tok.startsWith('--config=') || tok.startsWith('--target=')) {
      const name = tok.slice(0, tok.indexOf('='));
      opts[name.slice(2)] = tok.slice(tok.indexOf('=') + 1);
      continue;
    }
    rest.push(tok);
  }
  return { opts, rest };
}

function colorEnabled(opts, config) {
  if (opts.color !== undefined) return opts.color;
  if (opts.json) return false;
  if (process.env.NO_COLOR) return false;
  if (config?.color === 'always') return true;
  if (config?.color === 'never') return false;
  return Boolean(process.stdout.isTTY);
}

// ------------------------------------------------------------------- output -- //

let exitCode = 0;
let asciiOut = false;

// Perintah yang keluarannya sebagian besar konten pengguna: jangan di-ASCII-kan (R-1).
const CONTENT_COMMANDS = new Set(['say', 'last', 'chief', 'show', 'transcript', 'search', 'raw', 'exec', 'call', 'key', 'usage', 'config', 'api']);

function out(text = '') {
  const line = String(text);
  process.stdout.write(`${asciiOut ? toAscii(line) : line}\n`);
}

function err(text = '') {
  process.stderr.write(`${text}\n`);
}

const MAX_STDIN_BYTES = 1024 * 1024; // batas 1 MiB (sama dengan River Pilot `exec -i`)

/** Baca seluruh stdin sebagai UTF-8 dengan batas ukuran (R-13). */
function readStdinText(limit = MAX_STDIN_BYTES) {
  let buf;
  try {
    buf = readFileSync(0);
  } catch {
    buf = Buffer.alloc(0);
  }
  if (buf.length > limit) throw new UsageError(`stdin terlalu besar (${buf.length} byte > ${limit} byte)`);
  return buf.toString('utf8');
}

/**
 * Ambil pesan dari argumen posisional, stdin (`--stdin` / `-`), atau berkas (`@path`).
 * Menghindari ENAMETOOLONG: pesan panjang tetap dikirim lewat stdin (T-2).
 */
function resolveMessage(parts, { stdin = false } = {}) {
  if (stdin || (parts.length === 1 && (parts[0] === '-' || parts[0] === '@-'))) {
    return readStdinText().replace(/\r?\n$/, '');
  }
  if (parts.length === 1 && parts[0].startsWith('@') && parts[0] !== '@-') {
    const file = parts[0].slice(1);
    let stat;
    try {
      stat = fs.statSync(file);
    } catch {
      throw new UsageError(`berkas pesan tidak ditemukan: ${file}`);
    }
    if (stat.size > MAX_STDIN_BYTES) throw new UsageError(`berkas pesan terlalu besar (${stat.size} byte > ${MAX_STDIN_BYTES} byte): ${file}`);
    return fs.readFileSync(file, 'utf8');
  }
  return parts.join(' ');
}

const EFFORT_VALUES = ['low', 'medium', 'high', 'max'];
function checkEffort(effort) {
  if (effort === undefined || effort === null || effort === '') return undefined;
  const value = String(effort).toLowerCase();
  if (!EFFORT_VALUES.includes(value)) throw new UsageError(`effort harus salah satu dari: ${EFFORT_VALUES.join(', ')} (diberi: ${effort})`);
  return value;
}

/** Konversi nilai string CLI ke tipe JSON sederhana untuk `rp config set`. */
function coerceConfigValue(raw) {
  const s = String(raw);
  if (s === 'true') return true;
  if (s === 'false') return false;
  if (s === 'null') return null;
  if (s.trim() !== '' && Number.isFinite(Number(s))) return Number(s);
  return s;
}

function isLoopbackHost(host) {
  const h = String(host ?? '').trim().toLowerCase();
  return h === '127.0.0.1' || h === 'localhost' || h === '::1' || h === '[::1]';
}

function finish(result, { jsonMode, render }) {
  if (jsonMode) {
    if (result.stdout) process.stdout.write(result.stdout.endsWith('\n') ? result.stdout : `${result.stdout}\n`);
    if (result.stderr) process.stderr.write(result.stderr);
    exitCode = result.code;
    return;
  }
  if (result.json !== null && result.json !== undefined && result.ok) {
    const text = render ? render(result.json) : null;
    if (text !== null && text !== undefined && text !== '') out(text);
    else if (result.stdout) process.stdout.write(result.stdout);
    exitCode = result.code;
    return;
  }
  if (result.stdout) process.stdout.write(result.stdout.endsWith('\n') ? result.stdout : `${result.stdout}\n`);
  if (result.stderr) process.stderr.write(result.stderr.endsWith('\n') ? result.stderr : `${result.stderr}\n`);
  exitCode = result.code;
}

// ------------------------------------------------------------------- perintah -- //

async function main() {
  const { opts, rest } = makeOptions(process.argv.slice(2));
  const command = rest[0];
  const args = rest.slice(1);
  // Di konsol Windows lama (tanpa UTF-8) glyph Unicode diganti padanan ASCII.
  asciiOut = !opts.json && rest[0] !== 'raw' && !CONTENT_COMMANDS.has(rest[0]) && preferAscii();

  if (!command || command === 'help' || command === '--help' || command === '-h') {
    out(HELP);
    return;
  }
  if (command === '--version' || command === '-v') {
    out(`rp ${VERSION}`);
    return;
  }

  const client = new RiverPilot({
    exe: opts.exe,
    configFile: opts.config,
    env: process.env,
  });
  const config = client.config;
  const ink = createInk(colorEnabled(opts, config));
  const h = new Harness(client);
  const now = new Date();

  const show = (result, render) => finish(result, { jsonMode: opts.json, render });

  const needThread = (value, what = 'thread') => {
    if (!value) throw new UsageError(`${what} wajib diisi`);
    return String(value);
  };

  switch (command) {
    // ------------------------------------------------------ percakapan -- //
    case 'say': {
      const o = parseOpts(args, { flags: ['wait', 'no-wait'], values: ['timeout', 'thread', 'key'], aliases: { t: 'timeout' } });
      const message = o._.join(' ');
      if (!message) throw new UsageError('pesan wajib diisi: rp say "halo"');
      const wait = o['no-wait'] ? false : true;
      const r = await h.chiefSay(message, { wait, timeoutSecs: o.timeout, thread: o.thread, key: o.key });
      show(r, (json) => {
        if (typeof json === 'string') return json;
        const text = pick(json, 'reply', 'text', 'message', 'excerpt', 'response');
        return text !== undefined ? String(text) : stringify(json);
      });
      return;
    }

    case 'last':
    case 'chief': {
      const o = parseOpts(args, { flags: [], values: ['count', 'timeout'], aliases: { n: 'count' } });
      const count = Number(o.count ?? config.lastMessages ?? DEFAULT_CONFIG.lastMessages);
      const r = await client.cli(['chief']);
      if (o._[0]) {
        // `rp chief "pesan"` = kirim
        const message = o._.join(' ');
        const sent = await h.chiefSay(message, { wait: true, timeoutSecs: o.timeout });
        show(sent, (json) => (typeof json === 'string' ? json : stringify(json)));
        return;
      }
      show(r, (json) => {
        if (typeof json === 'string') return json;
        if (Array.isArray(json?.messages)) {
          const withText = json.messages.filter((m) => String(m.text ?? m.excerpt ?? '').trim());
          return withText.slice(-count).map((m) => `${ink.paint(fmtTime(m.at, now), 'gray')} ${m.kind === 'user' ? ink.paint('anda', 'cyan') : ink.paint('chief', 'green')}  ${clip(String(m.text ?? m.excerpt ?? '').replace(/\s+/g, ' '), 600)}`).join('\n');
        }
        if (typeof json?.text === 'string') return json.text;
        return stringify(json);
      });
      return;
    }

    // ------------------------------------------------------------ thread -- //
    case 'threads':
    case 'ls':
    case 'list': {
      const o = parseOpts(args, {
        flags: ['unread', 'needs-human'],
        values: ['warp', 'status', 'placement'],
      });
      const placement = o.placement;
      if (placement && !['active', 'backlog', 'retired'].includes(placement)) {
        throw new UsageError(`--placement harus active, backlog, atau retired (diberi: ${placement})`);
      }
      const [r, w] = await Promise.all([
        h.threadList({ warp: o.warp, status: o.status, placement, unread: o.unread, needsHuman: o['needs-human'] }),
        h.warps(),
      ]);
      const warpNames = new Map(Array.isArray(w.json) ? w.json.map((x) => [x.id, x.name]) : []);
      show(r, (json) => views.renderThreads(json, { ink, now, warpNames }));
      return;
    }

    case 'show': {
      const o = parseOpts(args, { flags: [], values: ['messages'], aliases: { m: 'messages' } });
      const thread = needThread(o._[0]);
      const r = await h.threadShow(thread, { messages: o.messages });
      show(r, (json) => views.renderThreadDetail(json, { ink, now }));
      return;
    }

    case 'new': {
      const o = parseOpts(args, {
        flags: ['worktree', 'wait'],
        values: ['title', 'cwd', 'model', 'effort', 'branch', 'host', 'key', 'flag', 'timeout'],
      });
      const message = o._.join(' ');
      if (!message) throw new UsageError('pesan wajib diisi: rp new "kerjakan ..."');
      const model = o.model ?? config.defaultModel ?? '';
      const effort = o.effort ?? config.defaultEffort ?? '';
      const r = await h.create(message, {
        cwd: o.cwd,
        title: o.title,
        model,
        effort,
        worktree: o.worktree,
        branch: o.branch,
        key: o.key,
        wait: o.wait,
        timeoutSecs: o.timeout,
        host: o.host,
        flags: o.flag,
      });
      show(r, (json) => (typeof json === 'string' ? json : stringify(json)));
      return;
    }

    case 'send': {
      const o = parseOpts(args, { flags: ['steer', 'wait'], values: ['key', 'timeout'] });
      const thread = needThread(o._[0]);
      const message = o._.slice(1).join(' ');
      if (!message) throw new UsageError('pesan wajib diisi: rp send <thread> "pesan"');
      const r = await h.send(thread, message, { steer: o.steer, wait: o.wait, key: o.key, timeoutSecs: o.timeout });
      show(r, (json) => (typeof json === 'string' ? json : stringify(json)));
      return;
    }

    case 'wait': {
      const o = parseOpts(args, { flags: [], values: ['timeout'] });
      const thread = needThread(o._[0]);
      const request = needThread(o._[1], 'request');
      const r = await h.wait(thread, request, { timeoutSecs: o.timeout });
      show(r, (json) => (typeof json === 'string' ? json : stringify(json)));
      return;
    }

    case 'stop': {
      const o = parseOpts(args, { flags: [], values: [] });
      show(await h.stop(needThread(o._[0])), null);
      return;
    }

    case 'move': {
      const o = parseOpts(args, { flags: [], values: ['warp'] });
      const thread = needThread(o._[0]);
      const placement = o._[1];
      if (placement && !['active', 'backlog', 'retired'].includes(placement)) {
        throw new UsageError('placement harus active, backlog, atau retired');
      }
      show(await h.move(thread, placement, { warp: o.warp }), null);
      return;
    }

    case 'rename': {
      const o = parseOpts(args, { flags: [], values: [] });
      const thread = needThread(o._[0]);
      const title = o._.slice(1).join(' ');
      if (!title) throw new UsageError('judul wajib diisi');
      show(await h.rename(thread, title), null);
      return;
    }

    case 'flag': {
      const o = parseOpts(args, { flags: ['off'], values: [] });
      const thread = needThread(o._[0]);
      const flagName = needThread(o._[1], 'flag');
      show(await h.flag(thread, flagName, { on: !o.off }), null);
      return;
    }

    case 'transcript': {
      const o = parseOpts(args, { flags: [], values: ['before', 'limit'] });
      const thread = needThread(o._[0]);
      const r = await h.transcript(thread, { before: o.before });
      show(r, (json) => views.renderTranscript(json, { ink, now, limit: Number(o.limit ?? 20) }));
      return;
    }

    // ------------------------------------------- model, reasoning, tools -- //
    case 'models': {
      const r = await h.models();
      show(r, (json) => views.renderModels(json, { ink }));
      return;
    }

    case 'model-route': {
      const r = await h.modelRoute();
      show(r, (json) => views.renderModelRoute(json, { ink }));
      return;
    }

    case 'model': {
      const o = parseOpts(args, { flags: [], values: ['model', 'effort', 'context-window'] });
      const thread = needThread(o._[0]);
      const r = await h.setModel(thread, { model: o.model, effort: o.effort, contextWindow: o['context-window'] });
      show(r, (json) => (typeof json === 'string' ? json : stringify(json)));
      return;
    }

    case 'effort': {
      const o = parseOpts(args, { flags: [], values: [] });
      const thread = needThread(o._[0]);
      const level = needThread(o._[1], 'level effort');
      const r = await h.setModel(thread, { effort: level });
      show(r, (json) => (typeof json === 'string' ? json : stringify(json)));
      return;
    }

    case 'approve-request': {
      const o = parseOpts(args, { flags: ['deny'], values: ['request'] });
      const thread = needThread(o._[0]);
      const r = await h.approveRequest(thread, { request: o.request, allow: !o.deny });
      show(r, (json) => (typeof json === 'string' ? json : stringify(json)));
      return;
    }

    case 'cancel-tool': {
      const o = parseOpts(args, { flags: [], values: ['call'] });
      const thread = needThread(o._[0]);
      const call = needThread(o.call, 'call');
      show(await h.cancelTool(thread, call), null);
      return;
    }

    case 'kill': {
      const o = parseOpts(args, { flags: ['with-tools'], values: [] });
      const thread = needThread(o._[0]);
      show(await h.killThread(thread, { withTools: o['with-tools'] }), null);
      return;
    }

    // ----------------------------------------------------- Needs you -- //
    case 'needs': {
      const r = await h.needs();
      const myConfig = readRiverConfigSummary();
      show(r, (json) => views.renderNeeds(json, { ink, now }));
      return;
    }

    case 'answer': {
      const o = parseOpts(args, { flags: ['skip'], values: ['question', 'text', 'choose', 'answers'] });
      const thread = needThread(o._[0]);
      const r = await h.answer(thread, { question: o.question, text: o.text, choose: o.choose, skip: o.skip, answers: o.answers });
      show(r, (json) => (typeof json === 'string' ? json : stringify(json)));
      return;
    }

    case 'approve': {
      const o = parseOpts(args, { flags: ['deny'], values: ['approval'] });
      const thread = needThread(o._[0]);
      const r = await h.approvePending(thread, { approval: o.approval, deny: o.deny });
      show(r, (json) => (typeof json === 'string' ? json : stringify(json)));
      return;
    }

    // ------------------------------------------------------- board, warps -- //
    case 'board': {
      const o = parseOpts(args, { flags: [], values: ['events', 'limit'] });
      const r = await h.board({ limit: o.limit });
      show(r, (json) => views.renderBoard(json, { ink, now, events: Number(o.events ?? config.eventCount ?? DEFAULT_CONFIG.eventCount) }));
      return;
    }

    case 'warps': {
      const r = await h.warps();
      show(r, (json) => views.renderWarps(json, { ink }));
      return;
    }

    // ------------------------------------------------ runtime & akun -- //
    case 'status': {
      const [daemon, threads, warps, models] = await Promise.all([client.daemon(['status']), h.threadList({}), h.warps(), h.models()]);
      if (opts.json) {
        out(JSON.stringify({ daemon: daemon.json, threads: threads.json, warps: warps.json, models: models.json }, null, 2));
        exitCode = daemon.ok ? EXIT.OK : daemon.code;
        return;
      }
      const outLines = [];
      if (daemon.json) outLines.push(views.renderDaemonStatus(daemon.json, { ink }));
      else outLines.push(ink.paint('daemon tidak terjangkau', 'red'));
      if (Array.isArray(threads.json)) {
        const by = (s) => threads.json.filter((t) => t.status === s).length;
        outLines.push(`  thread    ${threads.json.length} total · ${by('running')} jalan · ${by('idle')} idle${by('failed') ? ` · ${by('failed')} gagal` : ''}`);
      }
      if (Array.isArray(warps.json) && warps.json.length) outLines.push(`  warp      ${warps.json.map((w) => `${w.name} (${(w.counts?.running ?? 0)} jalan, ${(w.counts?.idle ?? 0)} idle)`).join(' · ')}`);
      const chief = threads.json?.find((t) => t.title === 'Chief of Staff');
      if (chief) outLines.push(`  chief     ${chief.title} · ${chief.status} · ${String(chief.id).slice(0, 8)}`);
      if (Array.isArray(models.json?.models)) outLines.push(`  model     ${models.json.models.length} tersedia · aktif ${models.json.models.find((m) => m.id === chief?.model)?.id ?? chief?.model ?? '-'}`);
      if (daemon.json?.executable) outLines.push(`  exe       ${daemon.json.executable}`);
      out(outLines.join('\n'));
      exitCode = daemon.ok ? EXIT.OK : daemon.code;
      return;
    }

    case 'runtime': {
      const [daemon, hosts, route, riverCfg] = await Promise.all([client.daemon(['status']), h.hosts(), h.modelRoute(), Promise.resolve(readRiverConfigSummary())]);
      if (opts.json) {
        out(JSON.stringify({ daemon: daemon.json, hosts: hosts.json, modelRoute: route.json, riverConfig: riverCfg }, null, 2));
        exitCode = daemon.ok ? EXIT.OK : daemon.code;
        return;
      }
      const lines = [];
      if (daemon.json) lines.push(views.renderDaemonStatus(daemon.json, { ink }));
      else lines.push(ink.paint('daemon tidak terjangkau', 'red'));
      if (hosts.json) {
        lines.push('');
        lines.push(views.renderHosts(hosts.json, { ink }));
      }
      if (route.json) {
        lines.push('');
        lines.push(views.renderModelRoute(route.json, { ink }));
      }
      if (riverCfg) {
        lines.push('');
        lines.push(ink.paint('AKUN', 'bold', 'gray'));
        lines.push(`  config    ${riverCfg.path}`);
        if (riverCfg.signIns.length) lines.push(`  sign in   ${riverCfg.signIns.join(', ')}`);
        if (riverCfg.providers.length) lines.push(`  provider  ${riverCfg.providers.map((p) => `${p.id}${p.api ? ` (${p.api})` : ''}`).join(', ')}`);
        if (riverCfg.defaultModel) lines.push(`  model     ${riverCfg.defaultModel}`);
        if (riverCfg.reviewModel) lines.push(`  review    ${riverCfg.reviewModel}`);
      } else {
        lines.push('');
        lines.push(ink.paint(`config River Pilot tidak ditemukan (${riverConfigPath()})`, 'yellow'));
      }
      out(lines.join('\n'));
      return;
    }

    case 'daemon': {
      if (!args.length) throw new UsageError('pakai: rp daemon <status|start|stop|run|hosts ...>');
      const r = await client.daemon(args, { timeoutSecs: 60 });
      if (opts.json) {
        out(JSON.stringify(r.json ?? r.stdout, null, 2));
        exitCode = r.code;
        return;
      }
      if (args[0] === 'status' && r.json) {
        out(views.renderDaemonStatus(r.json, { ink }));
        exitCode = r.code;
        return;
      }
      if (r.stdout) process.stdout.write(r.stdout.endsWith('\n') ? r.stdout : `${r.stdout}\n`);
      if (r.stderr) process.stderr.write(r.stderr);
      exitCode = r.code;
      return;
    }

    case 'hosts': {
      const r = await h.hosts();
      show(r, (json) => views.renderHosts(json, { ink }));
      return;
    }

    case 'targets': {
      const r = await h.targets();
      show(r, (json) => {
        if (Array.isArray(json) && json.length === 0) return ink.paint('(belum ada target; memakai daemon di mesin ini)', 'gray');
        return stringify(json);
      });
      return;
    }

    case 'target': {
      const sub = args[0];
      if (sub === 'add') {
        const o = parseOpts(args.slice(1), { flags: [], values: ['ssh', 'socket'] });
        const r = await h.addTarget(needThread(o._[0], 'nama'), { ssh: o.ssh, socket: o.socket });
        show(r, (json) => (typeof json === 'string' ? json : stringify(json)));
        return;
      }
      if (sub === 'remove') {
        const o = parseOpts(args.slice(1), { flags: [], values: [] });
        const r = await h.removeTarget(needThread(o._[0], 'nama'));
        show(r, (json) => (typeof json === 'string' ? json : stringify(json)));
        return;
      }
      const r = await h.targets();
      show(r, (json) => stringify(json));
      return;
    }

    case 'search': {
      const q = args.join(' ');
      if (!q) throw new UsageError('kata kunci wajib diisi');
      const r = await h.search(q);
      show(r, (json) => views.renderSearch(json, { ink }));
      return;
    }

    case 'context': {
      const o = parseOpts(args, { flags: [], values: [] });
      const r = await h.context(needThread(o._[0]));
      show(r, (json) => views.renderContext(json, { ink }));
      return;
    }

    case 'history': {
      const o = parseOpts(args, { flags: [], values: [] });
      const r = await h.history(needThread(o._[0]));
      show(r, (json) => stringify(json));
      return;
    }

    case 'waiting': {
      const o = parseOpts(args, { flags: [], values: [] });
      const r = await h.waiting(needThread(o._[0]));
      show(r, (json) => stringify(json));
      return;
    }

    // ------------------------------------------------------ low level -- //
    case 'act': {
      const name = args[0];
      if (!name) throw new UsageError('pakai: rp act <nama> k=v k:=json ...');
      const r = await h.act(name, parseFields(args.slice(1)));
      show(r, (json) => (typeof json === 'string' ? json : stringify(json)));
      return;
    }

    case 'workflow': {
      const o = parseOpts(args, { flags: [], values: ['thread'] });
      const op = o._[0];
      if (!op) throw new UsageError('pakai: rp workflow <operasi> [--thread T] k=v ...');
      const r = await h.workflow(op, parseFields(o._.slice(1)), { thread: o.thread });
      show(r, (json) => (typeof json === 'string' ? json : stringify(json)));
      return;
    }

    case 'backend': {
      const method = args[0];
      if (!method) throw new UsageError('pakai: rp backend <metode> k=v ...');
      const r = await h.backend(method, parseFields(args.slice(1)));
      show(r, (json) => (typeof json === 'string' ? json : stringify(json)));
      return;
    }

    case 'call': {
      const raw = args[0];
      if (!raw) throw new UsageError('pakai: rp call <json|->');
      const text = raw === '-' ? readFileSync(0, 'utf8') : raw;
      let request;
      try {
        request = JSON.parse(text);
      } catch (e) {
        throw new UsageError(`call butuh JSON yang valid: ${e.message}`);
      }
      const r = await h.call(request);
      show(r, (json) => stringify(json));
      return;
    }

    case 'raw': {
      if (!args.length) throw new UsageError('pakai: rp raw <args...>');
      const r = await client.cli(args, { json: false });
      if (r.stdout) process.stdout.write(r.stdout.endsWith('\n') ? r.stdout : `${r.stdout}\n`);
      if (r.stderr) process.stderr.write(r.stderr);
      exitCode = r.code;
      return;
    }

    case 'exec': {
      const o = parseOpts(args, { flags: ['stdin'], values: ['host', 'timeout'] });
      const command = o._.length ? o._ : [];
      if (!command.length) throw new UsageError('pakai: rp exec [--host H] [--stdin] -- <perintah...>');
      const input = o.stdin ? readFileSync(0, 'utf8') : undefined;
      const r = await h.exec({ host: o.host, stdin: o.stdin, timeoutSecs: o.timeout, command, input });
      if (r.stdout) process.stdout.write(r.stdout);
      if (r.stderr) process.stderr.write(r.stderr);
      exitCode = r.code;
      return;
    }

    case 'skill': {
      const o = parseOpts(args, { flags: ['memory'], values: [] });
      const r = await h.skill({ memory: o.memory });
      if (r.stdout) process.stdout.write(r.stdout);
      if (r.stderr) process.stderr.write(r.stderr);
      exitCode = r.code;
      return;
    }

    case 'setup': {
      const o = parseOpts(args, { flags: [], values: [] });
      const r = await h.setup(needThread(o._[0], 'destination'));
      if (r.stdout) process.stdout.write(r.stdout);
      if (r.stderr) process.stderr.write(r.stderr);
      exitCode = r.code;
      return;
    }

    // ------------------------------------------------------ kunci gateway -- //
    case 'key': {
      const o = parseOpts(args, { flags: ['reveal', 'json'], values: [] });
      const sub = o._[0] ?? 'show';
      const cfgFile = opts.config ? path.resolve(opts.config) : configPath();
      const envKey = process.env.GATEWAY_API_KEY || process.env.RP_GATEWAY_API_KEY || '';
      const cfgKey = String(config.gatewayApiKey ?? '');
      const source = envKey ? 'env GATEWAY_API_KEY' : cfgKey ? `config ${cfgFile}` : 'tidak ada';
      const active = envKey || cfgKey;
      if (sub === 'new' || sub === 'generate' || sub === 'gen') {
        const key = `sk-rp-${crypto.randomBytes(24).toString('hex')}`;
        const file = setConfigValue('gatewayApiKey', key, { file: opts.config });
        if (opts.json || o.json) out(JSON.stringify({ key: o.reveal ? key : maskSecret(key), path: file, masked: !o.reveal }));
        else {
          out(o.reveal ? key : maskSecret(key));
          out(ink.paint(`disimpan ke ${file}`, 'gray'));
          if (!o.reveal) out(ink.paint('(pakai `rp key new --reveal` untuk melihat lengkap; atau lihat dengan `rp key show --reveal`)', 'gray'));
          out('Pakai:  -H "Authorization: Bearer <kunci>"   (atau set GATEWAY_API_KEY=<kunci>)');
        }
        return;
      }
      if (sub === 'clear' || sub === 'remove') {
        const file = setConfigValue('gatewayApiKey', '', { file: opts.config });
        out(opts.json || o.json ? JSON.stringify({ cleared: true, path: file }) : `kunci gateway dihapus dari ${file}`);
        if (envKey) out(ink.paint('peringatan: GATEWAY_API_KEY di environment masih aktif', 'yellow'));
        return;
      }
      if (sub === 'set') {
        const value = o._[1];
        if (!value) throw new UsageError('pakai: rp key set <kunci>');
        const file = setConfigValue('gatewayApiKey', String(value), { file: opts.config });
        out(opts.json || o.json ? JSON.stringify({ path: file }) : `kunci gateway disimpan ke ${file}`);
        return;
      }
      // show
      // T-3: JSON juga disensor kecuali --reveal.
      if (opts.json || o.json) {
        out(JSON.stringify({
          active: active ? (o.reveal ? active : maskSecret(active)) : null,
          source,
          configKey: cfgKey ? (o.reveal ? cfgKey : maskSecret(cfgKey)) : null,
          envKey: envKey ? (o.reveal ? envKey : maskSecret(envKey)) : null,
          revealed: Boolean(o.reveal),
          file: cfgFile,
        }));
        return;
      }
      if (!active) {
        out('Belum ada kunci gateway.');
        out('Buat dengan:  rp key new       (disimpan di config rp, dipakai `rp serve`)');
        out('Atau set env:  GATEWAY_API_KEY=rahasia   (dipakai `rp serve` dan dicek saat request)');
        out('`rp serve` menolak berjalan tanpa kunci; pakai --no-auth untuk loopback tanpa auth.');
        return;
      }
      out(`kunci     ${o.reveal ? active : `${active.slice(0, 8)}…${active.slice(-4)}`}`);
      if (!o.reveal) out(ink.paint('(pakai `rp key show --reveal` untuk melihat lengkap)', 'gray'));
      out(`sumber    ${source}`);
      out(`berkas    ${cfgFile}`);
      return;
    }

    // ---------------------------------------------- gateway OpenAI-compatible -- //
    case 'serve':
    case 'gateway': {
      const o = parseOpts(args, { flags: ['gen-key', 'no-auth'], values: ['port', 'host', 'key', 'timeout', 'thread', 'cwd'] });
      const port = Number(o.port ?? process.env.RP_GATEWAY_PORT ?? config.gatewayPort ?? 8787);
      const host = o.host ?? process.env.RP_GATEWAY_HOST ?? config.gatewayHost ?? '127.0.0.1';
      let keyInfo = '';
      let apiKey = o.key ?? process.env.GATEWAY_API_KEY ?? process.env.RP_GATEWAY_API_KEY ?? config.gatewayApiKey ?? '';
      const cfgFile = opts.config ? path.resolve(opts.config) : configPath();
      if (o['gen-key'] && !apiKey) {
        apiKey = `sk-rp-${crypto.randomBytes(24).toString('hex')}`;
        setConfigValue('gatewayApiKey', apiKey, { file: opts.config });
        keyInfo = `baru, disimpan ke ${cfgFile}`;
      } else if (apiKey) {
        keyInfo = o.key ? '--key' : process.env.GATEWAY_API_KEY || process.env.RP_GATEWAY_API_KEY ? 'env GATEWAY_API_KEY' : `config ${cfgFile}`;
      }
      // K-1/T-1: tanpa kunci hanya boleh lewat --no-auth eksplisit, dan hanya di loopback.
      const allowNoAuth = Boolean(o['no-auth']);
      if (!apiKey && !allowNoAuth) {
        err('rp: gateway menolak berjalan tanpa kunci API.');
        err('  Buat kunci:  rp key new       (atau set GATEWAY_API_KEY, atau --key K, atau --gen-key)');
        err('  Untuk pengembangan lokal tanpa auth: tambahkan --no-auth (loopback saja).');
        exitCode = EXIT.USAGE;
        return;
      }
      if (!apiKey && allowNoAuth && !isLoopbackHost(host)) {
        err(`rp: --no-auth hanya boleh untuk loopback, bukan ${host}.`);
        exitCode = EXIT.USAGE;
        return;
      }
      const gatewayConfig = {
        ...config,
        gatewayThread: o.thread ?? config.gatewayThread,
        gatewayCwd: o.cwd ?? config.gatewayCwd,
      };
      const server = createGatewayServer({
        harness: h,
        config: gatewayConfig,
        apiKey,
        allowNoAuth,
        defaultTimeoutSecs: Number(o.timeout) > 0 ? Number(o.timeout) : 300,
      });
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, resolve);
      });
      // M-12: batas waktu + penutupan paksa koneksi keep-alive/SSE agar Ctrl-C tidak menggantung.
      server.headersTimeout = 60_000;
      server.requestTimeout = 0;
      server.keepAliveTimeout = 65_000;
      out('Gateway OpenAI-compatible berjalan:');
      out(`  http://${host}:${port}/v1`);
      out(`  model          ${gatewayConfig.gatewayModel || gatewayConfig.defaultModel || '(bawaan River Pilot)'}`);
      out(`  thread         ${gatewayConfig.gatewayThread}`);
      out(`  auth           ${apiKey ? `Bearer aktif (${keyInfo || 'kunci'})` : 'TANPA auth (--no-auth, loopback saja)'}`);
      if (!isLoopbackHost(host)) out('  peringatan     bind ke non-loopback; perlakukan kunci seperti rahasia jaringan');
      out('');
      out('Contoh:');
      out(`  curl http://${host}:${port}/v1/chat/completions \\`);
      out('    -H "Authorization: Bearer $GATEWAY_API_KEY" \\');
      out('    -H "Content-Type: application/json" \\');
      out(`    --data '{"model": "${gatewayConfig.gatewayModel || gatewayConfig.defaultModel || 'MODEL'}", "messages": [{"role": "user", "content": "Halo!"}]}'`);
      out('');
      out('Tekan Ctrl-C untuk berhenti.');
      await new Promise((resolve) => {
        const stop = () => {
          server.close(() => resolve());
          server.closeIdleConnections?.();
          server.closeAllConnections?.();
          setTimeout(resolve, 2000).unref?.();
        };
        process.once('SIGINT', stop);
        process.once('SIGTERM', stop);
      });
      exitCode = EXIT.OK;
      return;
    }

    // -------------------------------------------------------- utilitas -- //
    case 'usage': {
      const o = parseOpts(args, { flags: [], values: ['limit'] });
      const log = new UsageLog(statePath('usage.jsonl'));
      const rows = log.entries();
      const summary = log.summary(rows); // R-3: baca berkas sekali
      if (opts.json || o.json) {
        out(JSON.stringify({ file: log.file, summary, entries: rows }, null, 2));
        return;
      }
      if (!rows.length) {
        out('Belum ada catatan pemakaian. Jalankan `rp serve` lalu kirim permintaan ke gateway.');
        out(ink.paint(`berkas: ${log.file}`, 'gray'));
        return;
      }
      const limit = Number(o.limit) > 0 ? Number(o.limit) : 15;
      out(ink.paint('Ringkasan pemakaian token gateway (perkiraan ±4 karakter/token)', 'bold'));
      out(`  berkas     ${log.file}`);
      out(`  permintaan ${summary.requests}`);
      out(`  input      ${summary.prompt_tokens} token   (cache: ${summary.cached_tokens})`);
      out(`  output     ${summary.completion_tokens} token   (reasoning: ${summary.reasoning_tokens})`);
      out(`  total      ${summary.total_tokens} token`);
      out(`  rentang    ${summary.since ?? '-'}  →  ${summary.until ?? '-'}`);
      const tableRows = [['MODEL', 'REQ', 'INPUT', 'OUTPUT', 'TOTAL']];
      for (const [name, v] of Object.entries(summary.by_model)) tableRows.push([name, String(v.requests), String(v.prompt_tokens), String(v.completion_tokens), String(v.total_tokens)]);
      out('');
      out(views.table(tableRows, { ink }));
      if (Object.keys(summary.by_user).length) {
        const userRows = [['USER', 'REQ', 'TOTAL']];
        for (const [name, v] of Object.entries(summary.by_user)) userRows.push([name, String(v.requests), String(v.total_tokens)]);
        out('');
        out(views.table(userRows, { ink }));
      }
      const recent = rows.slice(-limit);
      out('');
      out(ink.paint(`Catatan terakhir (${recent.length} dari ${rows.length})`, 'bold'));
      for (const r of recent) {
        const who = r.user ? ` user=${r.user}` : '';
        out(`  ${r.at}  ${r.model}  ${r.prompt_tokens}+${r.completion_tokens}=${r.total_tokens} tok  ${r.outcome}${who}  thread=${String(r.thread_id ?? '').slice(0, 8)}`);
      }
      return;
    }

    case 'doctor': {
      const report = await runDoctor(client, h, { ink, now });
      if (opts.json) {
        out(JSON.stringify(report, null, 2));
      } else {
        out(views.renderDoctor(report, { ink }));
      }
      exitCode = report.lines.every((l) => l.ok || l.warn) ? EXIT.OK : EXIT.FAIL;
      return;
    }

    case 'config': {
      const sub = args[0] ?? 'show';
      if (sub === 'path') {
        out(configPath());
        return;
      }
      if (sub === 'init') {
        const force = args.includes('--force');
        const res = saveDefaultConfig({ force });
        out(res.written ? `✓ ditulis: ${res.path}` : `sudah ada: ${res.path} (pakai --force untuk menimpa)`);
        return;
      }
      if (sub === 'show') {
        const reveal = args.includes('--reveal');
        const loaded = loadConfig(process.env, process.platform, opts.config ? path.resolve(opts.config) : null);
        if (loaded.warnings?.length) for (const w of loaded.warnings) err(`rp: peringatan config: ${w}`);
        // T-3: rahasia disensor di keluaran default.
        const shown = { ...loaded.config };
        for (const k of SECRET_KEYS) if (shown[k]) shown[k] = maskSecret(shown[k], { reveal });
        out(loaded.path);
        out(JSON.stringify(shown, null, 2));
        if (!reveal && SECRET_KEYS.some((k) => loaded.config[k])) out(ink.paint('(rahasia disensor; pakai `rp config show --reveal` untuk melihat lengkap)', 'gray'));
        const summary = readRiverConfigSummary();
        if (summary) {
          out('');
          out(`config River Pilot (ringkasan, read-only): ${summary.path}`);
          if (summary.signIns.length) out(`  sign in: ${summary.signIns.join(', ')}`);
        }
        return;
      }
      if (sub === 'set') {
        const key = args[1];
        const value = args[2];
        if (!key) throw new UsageError('pakai: rp config set <kunci> <nilai>');
        const file = setConfigValue(key, coerceConfigValue(value ?? ''), { file: opts.config });
        out(`disimpan: ${key} → ${file}`);
        return;
      }
      if (sub === 'unset') {
        const key = args[1];
        if (!key) throw new UsageError('pakai: rp config unset <kunci>');
        const file = unsetConfigValue(key, { file: opts.config });
        out(`dihapus: ${key} → ${file}`);
        return;
      }
      throw new UsageError('pakai: rp config [show|path|init|set|unset]');
    }

    case 'api': {
      const rows = [['TOOL HARNESS', 'PERINTAH rp', 'METODE API']];
      for (const [a, b, c] of HARNESS_MAP) rows.push([a, b, c]);
      out(ink.paint('Peta padanan: tool harness → perintah rp → metode API', 'bold'));
      out('');
      out(views.table(rows, { ink }));
      out('');
      out('Contoh API:');
      out('  import { open } from "river-cli-api";');
      out('  const { rp, harness } = open();');
      out('  const state = await harness.state();');
      out('  const t = await harness.threadList({ warp: "Staff" });');
      out('  const models = await harness.models();');
      return;
    }

    default:
      throw new UsageError(`perintah tidak dikenal: ${command}`);
  }
}

function parseFields(tokens) {
  const fields = {};
  for (const tok of tokens) {
    const eqJson = tok.indexOf(':=');
    const eq = tok.indexOf('=');
    if (eqJson > 0 && (eq === -1 || eqJson <= eq)) {
      const key = tok.slice(0, eqJson);
      const raw = tok.slice(eqJson + 2);
      try {
        fields[key] = JSON.parse(raw);
      } catch {
        fields[key] = raw;
      }
    } else if (eq > 0) {
      fields[tok.slice(0, eq)] = tok.slice(eq + 1);
    } else {
      fields[tok] = true;
    }
  }
  return fields;
}

async function runDoctor(client, h, { ink, now }) {
  const lines = [];
  const add = (ok, label, value, warn = false) => lines.push({ ok, warn, label, value });

  if (client.exe) add(true, 'executable', client.exe);
  else add(false, 'executable', 'river-pilot tidak ditemukan — set RP_EXE atau kunci "exe" di config');

  if (client.configWarning) add(false, 'config', client.configWarning, true);
  else add(true, 'config', client.configFile ? `${client.configFile}${client.configExists ? '' : ' (bawaan, belum ditulis)'}` : 'bawaan');

  if (client.available) {
    const d = await client.daemon(['status']);
    if (d.json) {
      add(true, 'daemon', `${d.json.running ? 'running' : 'berhenti'} · pid ${d.json.pid ?? '-'} · ${d.json.version ?? '-'}`);
      add(Boolean(d.json.running), 'host', `${d.json.name ?? '-'} · ${d.json.host ?? '-'}`);
    } else {
      add(false, 'daemon', (d.stderr || 'tidak bisa dihubungi').trim().split('\n')[0]);
    }
    const t = await h.threadList({});
    if (t.ok && Array.isArray(t.json)) {
      add(true, 'cli → daemon', `terhubung · ${t.json.length} thread`);
      const chief = t.json.find((x) => x.title === 'Chief of Staff');
      // R-2: Chief of Staff tidak wajib (bisa di-rename/retire); ketiadaannya hanya peringatan.
      add(Boolean(chief), 'Chief of Staff', chief ? `${chief.title} · ${chief.status} · ${String(chief.id).slice(0, 8)}` : 'tidak ada thread berjudul "Chief of Staff" (info saja)', !chief);
    } else {
      add(false, 'cli → daemon', (t.stderr || 'gagal').trim().split('\n')[0]);
    }
    const m = await h.models();
    if (m.json?.models) add(m.json.models.length > 0, 'model', `${m.json.models.length} tersedia · ${m.json.models[0]?.id ?? '-'}`);
    else add(false, 'model', (m.stderr || JSON.stringify(m.json) || 'gagal').trim().split('\n')[0]);
  }
  return { lines, ok: lines.every((l) => l.ok) };
}

main()
  .then(() => {
    process.exitCode = exitCode;
  })
  .catch((e) => {
    if (e instanceof UsageError) {
      err(`rp: ${e.message}`);
      err('Jalankan `rp --help` untuk daftar perintah.');
      process.exitCode = EXIT.USAGE;
    } else {
      err(`rp: ${e?.message ?? e}`);
      process.exitCode = EXIT.FAIL;
    }
  });
