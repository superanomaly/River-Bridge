import fs from 'node:fs';
import process from 'node:process';
import { UsageError } from '../errors.js';

export const MAX_STDIN_BYTES = 1024 * 1024;

export const CONTENT_COMMANDS = new Set(['say', 'last', 'chief', 'show', 'transcript', 'search', 'raw', 'exec', 'call', 'key', 'usage', 'config', 'api']);

function stdinTooLarge(total, limit) {
  return new UsageError(`stdin terlalu besar (${total} byte > ${limit} byte)`);
}

function collectStdin(stream, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let overflow = false;
    const cleanup = () => {
      stream.off('data', onData);
      stream.off('end', onEnd);
      stream.off('error', onError);
    };
    const onData = (chunk) => {
      total += chunk.length;
      if (overflow) return;
      if (total > limit) {
        overflow = true;
        chunks.length = 0;
        return;
      }
      chunks.push(chunk);
    };
    const onEnd = () => {
      cleanup();
      if (overflow) reject(stdinTooLarge(total, limit));
      else resolve(Buffer.concat(chunks).toString('utf8'));
    };
    const onError = (error) => {
      cleanup();
      reject(error);
    };
    stream.on('data', onData);
    stream.on('end', onEnd);
    stream.on('error', onError);
    stream.resume();
  });
}

export function readStdinText(limit = MAX_STDIN_BYTES) {
  return collectStdin(process.stdin, limit);
}

export async function resolveMessage(parts, { stdin = false } = {}) {
  if (stdin || (parts.length === 1 && (parts[0] === '-' || parts[0] === '@-'))) {
    const text = await readStdinText();
    return text.replace(/\r?\n$/, '');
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

export function stringify(value) {
  if (typeof value === 'string') return value;
  if (value === undefined || value === null) return '';
  return JSON.stringify(value);
}

export function colorEnabled(opts, config, { env = process.env, isTTY = false } = {}) {
  if (opts.color !== undefined) return opts.color;
  if (opts.json) return false;
  if (env.NO_COLOR) return false;
  if (config?.color === 'always') return true;
  if (config?.color === 'never') return false;
  return Boolean(isTTY);
}
