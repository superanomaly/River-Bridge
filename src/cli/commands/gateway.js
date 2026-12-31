import crypto from 'node:crypto';
import path from 'node:path';
import process from 'node:process';
import { configPath, maskSecret, setConfigValue } from '../../config.js';
import { EXIT, UsageError } from '../../errors.js';
import { createGatewayServer } from '../../gateway.js';
import { isLoopbackHost } from '../../gateway/security.js';
import { parseOpts } from '../args.js';

const KEY_BYTES = 24;
const KEY_PREFIX = 'sk-rp-';
const HEADERS_TIMEOUT_MS = 60_000;
const KEEP_ALIVE_TIMEOUT_MS = 65_000;
const SHUTDOWN_GRACE_MS = 2000;
const DEFAULT_GATEWAY_PORT = 8787;
const DEFAULT_SERVE_TIMEOUT_SECS = 300;

function newKey() {
  return `${KEY_PREFIX}${crypto.randomBytes(KEY_BYTES).toString('hex')}`;
}

function activeKeyInfo(ctx, envKey) {
  const cfgFile = ctx.opts.config ? path.resolve(ctx.opts.config) : configPath();
  const cfgKey = String(ctx.config.gatewayApiKey ?? '');
  const source = envKey ? 'env GATEWAY_API_KEY' : cfgKey ? `config ${cfgFile}` : 'tidak ada';
  return { cfgFile, cfgKey, envKey, active: envKey || cfgKey, source };
}

function keyJson(ctx, info, reveal) {
  const masked = (value) => (value ? (reveal ? value : maskSecret(value)) : null);
  return JSON.stringify({
    active: info.active ? masked(info.active) : null,
    source: info.source,
    configKey: info.cfgKey ? masked(info.cfgKey) : null,
    envKey: info.envKey ? masked(info.envKey) : null,
    revealed: Boolean(reveal),
    file: info.cfgFile,
  });
}

function keyCreate(ctx, o) {
  const key = newKey();
  const file = setConfigValue('gatewayApiKey', key, { file: ctx.opts.config });
  if (ctx.opts.json || o.json) {
    ctx.out(JSON.stringify({ key: o.reveal ? key : maskSecret(key), path: file, masked: !o.reveal }));
    return;
  }
  ctx.out(o.reveal ? key : maskSecret(key));
  ctx.out(ctx.ink.paint(`disimpan ke ${file}`, 'gray'));
  if (!o.reveal) ctx.out(ctx.ink.paint('(pakai `rp key new --reveal` untuk melihat lengkap; atau lihat dengan `rp key show --reveal`)', 'gray'));
  ctx.out('Pakai:  -H "Authorization: Bearer <kunci>"   (atau set GATEWAY_API_KEY=<kunci>)');
}

function keyClear(ctx, o, info) {
  const file = setConfigValue('gatewayApiKey', '', { file: ctx.opts.config });
  ctx.out(ctx.opts.json || o.json ? JSON.stringify({ cleared: true, path: file }) : `kunci gateway dihapus dari ${file}`);
  if (info.envKey) ctx.out(ctx.ink.paint('peringatan: GATEWAY_API_KEY di environment masih aktif', 'yellow'));
}

function keySet(ctx, o) {
  const value = o._[1];
  if (!value) throw new UsageError('pakai: rp key set <kunci>');
  const file = setConfigValue('gatewayApiKey', String(value), { file: ctx.opts.config });
  ctx.out(ctx.opts.json || o.json ? JSON.stringify({ path: file }) : `kunci gateway disimpan ke ${file}`);
}

function keyShow(ctx, o, info) {
  if (ctx.opts.json || o.json) {
    ctx.out(keyJson(ctx, info, o.reveal));
    return;
  }
  if (!info.active) {
    ctx.out('Belum ada kunci gateway.');
    ctx.out('Buat dengan:  rp key new       (disimpan di config rp, dipakai `rp serve`)');
    ctx.out('Atau set env:  GATEWAY_API_KEY=rahasia   (dipakai `rp serve` dan dicek saat request)');
    ctx.out('`rp serve` menolak berjalan tanpa kunci; pakai --no-auth untuk loopback tanpa auth.');
    return;
  }
  ctx.out(`kunci     ${o.reveal ? info.active : `${info.active.slice(0, 8)}…${info.active.slice(-4)}`}`);
  if (!o.reveal) ctx.out(ctx.ink.paint('(pakai `rp key show --reveal` untuk melihat lengkap)', 'gray'));
  ctx.out(`sumber    ${info.source}`);
  ctx.out(`berkas    ${info.cfgFile}`);
}

async function key(ctx) {
  const o = parseOpts(ctx.args, { flags: ['reveal', 'json'], values: [] });
  const sub = o._[0] ?? 'show';
  const envKey = ctx.env.GATEWAY_API_KEY || ctx.env.RP_GATEWAY_API_KEY || '';
  const info = activeKeyInfo(ctx, envKey);
  if (sub === 'new' || sub === 'generate' || sub === 'gen') return keyCreate(ctx, o);
  if (sub === 'clear' || sub === 'remove') return keyClear(ctx, o, info);
  if (sub === 'set') return keySet(ctx, o);
  return keyShow(ctx, o, info);
}

function serveRefusal(apiKey, allowNoAuth, host) {
  if (!apiKey && !allowNoAuth) {
    return [
      'rp: gateway menolak berjalan tanpa kunci API.',
      '  Buat kunci:  rp key new       (atau set GATEWAY_API_KEY, atau --key K, atau --gen-key)',
      '  Untuk pengembangan lokal tanpa auth: tambahkan --no-auth (loopback saja).',
    ];
  }
  if (!apiKey && allowNoAuth && !isLoopbackHost(host)) {
    return [`rp: --no-auth hanya boleh untuk loopback, bukan ${host}.`];
  }
  return null;
}

function serveBanner({ host, port, gatewayConfig, apiKey, keyInfo }) {
  const model = gatewayConfig.gatewayModel || gatewayConfig.defaultModel || '(bawaan River Pilot)';
  const lines = [
    'Gateway OpenAI-compatible berjalan:',
    `  http://${host}:${port}/v1`,
    `  model          ${model}`,
    `  thread         ${gatewayConfig.gatewayThread}`,
    `  auth           ${apiKey ? `Bearer aktif (${keyInfo || 'kunci'})` : 'TANPA auth (--no-auth, loopback saja)'}`,
  ];
  if (!isLoopbackHost(host)) lines.push('  peringatan     bind ke non-loopback; perlakukan kunci seperti rahasia jaringan');
  lines.push(
    '',
    'Contoh:',
    `  curl http://${host}:${port}/v1/chat/completions \\`,
    '    -H "Authorization: Bearer $GATEWAY_API_KEY" \\',
    '    -H "Content-Type: application/json" \\',
    `    --data '{"model": "${gatewayConfig.gatewayModel || gatewayConfig.defaultModel || 'MODEL'}", "messages": [{"role": "user", "content": "Halo!"}]}'`,
    '',
    'Tekan Ctrl-C untuk berhenti.',
  );
  return lines.join('\n');
}

async function serve(ctx) {
  const o = parseOpts(ctx.args, { flags: ['gen-key', 'no-auth'], values: ['port', 'host', 'key', 'timeout', 'thread', 'cwd'] });
  const port = Number(o.port ?? ctx.env.RP_GATEWAY_PORT ?? ctx.config.gatewayPort ?? DEFAULT_GATEWAY_PORT);
  const host = o.host ?? ctx.env.RP_GATEWAY_HOST ?? ctx.config.gatewayHost ?? '127.0.0.1';
  let keyInfo = '';
  let apiKey = o.key ?? ctx.env.GATEWAY_API_KEY ?? ctx.env.RP_GATEWAY_API_KEY ?? ctx.config.gatewayApiKey ?? '';
  const cfgFile = ctx.opts.config ? path.resolve(ctx.opts.config) : configPath();
  if (o['gen-key'] && !apiKey) {
    apiKey = newKey();
    setConfigValue('gatewayApiKey', apiKey, { file: ctx.opts.config });
    keyInfo = `baru, disimpan ke ${cfgFile}`;
  } else if (apiKey) {
    const fromEnv = ctx.env.GATEWAY_API_KEY || ctx.env.RP_GATEWAY_API_KEY;
    keyInfo = o.key ? '--key' : fromEnv ? 'env GATEWAY_API_KEY' : `config ${cfgFile}`;
  }
  const allowNoAuth = Boolean(o['no-auth']);
  const refusals = serveRefusal(apiKey, allowNoAuth, host);
  if (refusals) {
    for (const line of refusals) ctx.err(line);
    ctx.exitCode = EXIT.USAGE;
    return;
  }
  const gatewayConfig = {
    ...ctx.config,
    gatewayThread: o.thread ?? ctx.config.gatewayThread,
    gatewayCwd: o.cwd ?? ctx.config.gatewayCwd,
  };
  const server = createGatewayServer({
    harness: ctx.h,
    config: gatewayConfig,
    apiKey,
    allowNoAuth,
    defaultTimeoutSecs: Number(o.timeout) > 0 ? Number(o.timeout) : DEFAULT_SERVE_TIMEOUT_SECS,
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, resolve);
  });
  server.headersTimeout = HEADERS_TIMEOUT_MS;
  server.requestTimeout = 0;
  server.keepAliveTimeout = KEEP_ALIVE_TIMEOUT_MS;
  ctx.out(serveBanner({ host, port, gatewayConfig, apiKey, keyInfo }));
  await new Promise((resolve) => {
    const stop = () => {
      server.close(() => resolve());
      server.closeIdleConnections?.();
      server.closeAllConnections?.();
      setTimeout(resolve, SHUTDOWN_GRACE_MS).unref?.();
    };
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
  });
  ctx.exitCode = EXIT.OK;
}

export const gatewayCommands = { key, serve, gateway: serve };
