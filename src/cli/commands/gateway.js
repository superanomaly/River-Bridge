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
  const source = envKey ? 'env GATEWAY_API_KEY' : cfgKey ? `config ${cfgFile}` : 'none';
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
  ctx.out(ctx.ink.paint(`saved to ${file}`, 'gray'));
  if (!o.reveal) ctx.out(ctx.ink.paint('(use `rp key new --reveal` to see it in full; or view it with `rp key show --reveal`)', 'gray'));
  ctx.out('Use:  -H "Authorization: Bearer <key>"   (or set GATEWAY_API_KEY=<key>)');
}

function keyClear(ctx, o, info) {
  const file = setConfigValue('gatewayApiKey', '', { file: ctx.opts.config });
  ctx.out(ctx.opts.json || o.json ? JSON.stringify({ cleared: true, path: file }) : `gateway key removed from ${file}`);
  if (info.envKey) ctx.out(ctx.ink.paint('warning: GATEWAY_API_KEY is still active in the environment', 'yellow'));
}

function keySet(ctx, o) {
  const value = o._[1];
  if (!value) throw new UsageError('usage: rp key set <key>');
  const file = setConfigValue('gatewayApiKey', String(value), { file: ctx.opts.config });
  ctx.out(ctx.opts.json || o.json ? JSON.stringify({ path: file }) : `gateway key saved to ${file}`);
}

function keyShow(ctx, o, info) {
  if (ctx.opts.json || o.json) {
    ctx.out(keyJson(ctx, info, o.reveal));
    return;
  }
  if (!info.active) {
    ctx.out('No gateway key yet.');
    ctx.out('Create one with:  rp key new       (stored in rp config, used by `rp serve`)');
    ctx.out('Or set env:  GATEWAY_API_KEY=secret   (used by `rp serve` and checked on requests)');
    ctx.out('`rp serve` refuses to run without a key; use --no-auth for unauthenticated loopback.');
    return;
  }
  ctx.out(`key       ${o.reveal ? info.active : `${info.active.slice(0, 8)}…${info.active.slice(-4)}`}`);
  if (!o.reveal) ctx.out(ctx.ink.paint('(use `rp key show --reveal` to see it in full)', 'gray'));
  ctx.out(`sumber    ${info.source}`);
  ctx.out(`file      ${info.cfgFile}`);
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
      'rp: gateway refuses to run without an API key.',
      '  Create a key:  rp key new       (or set GATEWAY_API_KEY, or --key K, or --gen-key)',
      '  For local development without auth: add --no-auth (loopback only).',
    ];
  }
  if (!apiKey && allowNoAuth && !isLoopbackHost(host)) {
    return [`rp: --no-auth is only allowed for loopback, not ${host}.`];
  }
  return null;
}

function serveBanner({ host, port, gatewayConfig, apiKey, keyInfo }) {
  const model = gatewayConfig.gatewayModel || gatewayConfig.defaultModel || '(River Pilot default)';
  const lines = [
    'OpenAI-compatible gateway running:',
    `  http://${host}:${port}/v1`,
    `  model          ${model}`,
    `  thread         ${gatewayConfig.gatewayThread}`,
    `  auth           ${apiKey ? `Bearer active (${keyInfo || 'key'})` : 'NO auth (--no-auth, loopback only)'}`,
  ];
  if (!isLoopbackHost(host)) lines.push('  warning        bound to non-loopback; treat the key like a network secret');
  lines.push(
    '',
    'Example:',
    `  curl http://${host}:${port}/v1/chat/completions \\`,
    '    -H "Authorization: Bearer $GATEWAY_API_KEY" \\',
    '    -H "Content-Type: application/json" \\',
    `    --data '{"model": "${gatewayConfig.gatewayModel || gatewayConfig.defaultModel || 'MODEL'}", "messages": [{"role": "user", "content": "Hello!"}]}'`,
    '',
    'Press Ctrl-C to stop.',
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
    keyInfo = `new, saved to ${cfgFile}`;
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
