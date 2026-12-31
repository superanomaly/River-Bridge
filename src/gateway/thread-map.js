import fs from 'node:fs';
import { writeJsonAtomic } from './storage.js';

const DEFAULT_MAX_ENTRIES = 5000;

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function validEntries(data) {
  if (!isPlainObject(data)) return {};
  const out = {};
  for (const [key, value] of Object.entries(data)) {
    if (typeof key === 'string' && key && typeof value === 'string' && value) out[key] = value;
  }
  return out;
}

export class ThreadMap {
  constructor(file, { maxEntries = DEFAULT_MAX_ENTRIES, onError = null } = {}) {
    this.file = file;
    this.maxEntries = Number(maxEntries) > 0 ? Number(maxEntries) : DEFAULT_MAX_ENTRIES;
    this.onError = onError;
    this._data = null;
    this._mtime = 0;
  }

  _report(action, error) {
    if (typeof this.onError === 'function') this.onError({ action, error, file: this.file });
  }

  _syncMtime() {
    try {
      this._mtime = fs.statSync(this.file).mtimeMs;
    } catch (error) {
      this._mtime = 0;
      this._report('stat', error);
    }
  }

  load() {
    let stat;
    try {
      stat = fs.statSync(this.file);
    } catch (error) {
      if (error?.code !== 'ENOENT') this._report('stat', error);
      this._data ??= {};
      return this._data;
    }
    if (this._data && stat.mtimeMs === this._mtime) return this._data;
    try {
      this._data = validEntries(JSON.parse(fs.readFileSync(this.file, 'utf8')));
    } catch (error) {
      this._report('parse', error);
      this._data ??= {};
      return this._data;
    }
    this._mtime = stat.mtimeMs;
    return this._data;
  }

  snapshot() {
    return { ...this.load() };
  }

  get(key) {
    return this.load()[key] ?? null;
  }

  hasKey(key) {
    return key in this.load();
  }

  hasThread(threadId) {
    return Object.values(this.load()).includes(threadId);
  }

  set(key, threadId) {
    const data = { ...this.load(), [key]: threadId };
    const keys = Object.keys(data);
    if (keys.length > this.maxEntries) {
      for (const stale of keys.slice(0, keys.length - this.maxEntries)) delete data[stale];
    }
    writeJsonAtomic(this.file, data);
    this._data = data;
    this._syncMtime();
    return threadId;
  }

  remove(key) {
    const data = this.load();
    if (!(key in data)) return;
    const next = { ...data };
    delete next[key];
    writeJsonAtomic(this.file, next);
    this._data = next;
    this._syncMtime();
  }

  prune(existingIds = []) {
    const keep = new Set(existingIds);
    const data = this.load();
    const next = {};
    let removed = 0;
    for (const [key, value] of Object.entries(data)) {
      if (keep.has(value)) next[key] = value;
      else removed += 1;
    }
    if (removed) {
      writeJsonAtomic(this.file, next);
      this._data = next;
      this._syncMtime();
    }
    return removed;
  }
}
