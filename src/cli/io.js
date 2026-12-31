import fs from 'node:fs';
import { UsageError } from '../errors.js';

export const MAX_STDIN_BYTES = 1024 * 1024;

export const CONTENT_COMMANDS = new Set(['say', 'last', 'chief', 'show', 'transcript', 'search', 'raw', 'exec', 'call', 'key', 'usage', 'config', 'api']);

export function readStdinText(limit = MAX_STDIN_BYTES) {
  let buffer;
  try {
    buffer = fs.readFileSync(0);
  } catch (error) {
    if (error?.code !== 'EAGAIN' && error?.code !== 'EOF' && error?.code !== 'EBADF') throw error;
    buffer = Buffer.alloc(0);
  }
  if (buffer.length > limit) throw new UsageError(`stdin terlalu besar (${buffer.length} byte > ${limit} byte)`);
  return buffer.toString('utf8');
}

export function resolveMessage(parts, { stdin = false } = {}) {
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

export function writeLine(stream, text) {
  if (!text) return;
  stream.write(text.endsWith('\n') ? text : `${text}\n`);
}

export function writeRaw(stream, text) {
  if (text) stream.write(text);
}
