import fs from 'node:fs';
import path from 'node:path';

const DEFAULT_MAX_BYTES = 10 * 1024 * 1024;
const NO_KEY_LABEL = '(tanpa)';

function emptyBucket() {
  return { requests: 0, prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export class UsageLog {
  constructor(file, { maxBytes = DEFAULT_MAX_BYTES, onError = null } = {}) {
    this.file = file;
    this.maxBytes = Number(maxBytes) > 0 ? Number(maxBytes) : DEFAULT_MAX_BYTES;
    this.onError = onError;
  }

  _report(action, error) {
    if (typeof this.onError === 'function') this.onError({ action, error, file: this.file });
  }

  rotate(incoming = 0) {
    let stat;
    try {
      stat = fs.statSync(this.file);
    } catch (error) {
      if (error?.code !== 'ENOENT') this._report('stat', error);
      return false;
    }
    if (stat.size + incoming <= this.maxBytes) return false;
    try {
      fs.renameSync(this.file, `${this.file}.1`);
      return true;
    } catch (error) {
      this._report('rotate', error);
      return false;
    }
  }

  append(entry) {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const line = `${JSON.stringify(entry)}\n`;
    this.rotate(Buffer.byteLength(line, 'utf8'));
    fs.appendFileSync(this.file, line, 'utf8');
    return entry;
  }

  entries() {
    let raw;
    try {
      raw = fs.readFileSync(this.file, 'utf8');
    } catch (error) {
      if (error?.code !== 'ENOENT') this._report('read', error);
      return [];
    }
    return this._parseRows(raw);
  }

  _parseRows(raw) {
    const out = [];
    for (const line of raw.split('\n')) {
      if (!line.trim()) continue;
      try {
        const row = JSON.parse(line);
        if (isPlainObject(row)) out.push(row);
      } catch (error) {
        this._report('parse', error);
      }
    }
    return out;
  }

  summary(rows = null) {
    return UsageLog.summarize(rows ?? this.entries());
  }

  static summarize(rows = []) {
    const list = Array.isArray(rows) ? rows : [];
    const sum = {
      requests: list.length,
      prompt_tokens: 0,
      completion_tokens: 0,
      total_tokens: 0,
      cached_tokens: 0,
      reasoning_tokens: 0,
      estimated: true,
      since: list.length ? list[0].at ?? null : null,
      until: list.length ? list[list.length - 1].at ?? null : null,
      by_model: {},
      by_user: {},
      by_outcome: {},
    };
    const bump = (bucket, key, row) => {
      const label = key || NO_KEY_LABEL;
      bucket[label] ??= emptyBucket();
      bucket[label].requests += 1;
      bucket[label].prompt_tokens += row.prompt_tokens ?? 0;
      bucket[label].completion_tokens += row.completion_tokens ?? 0;
      bucket[label].total_tokens += row.total_tokens ?? 0;
    };
    for (const row of list) {
      sum.prompt_tokens += row.prompt_tokens ?? 0;
      sum.completion_tokens += row.completion_tokens ?? 0;
      sum.total_tokens += row.total_tokens ?? 0;
      sum.cached_tokens += row.cached_tokens ?? 0;
      sum.reasoning_tokens += row.reasoning_tokens ?? 0;
      bump(sum.by_model, row.model, row);
      bump(sum.by_user, row.user, row);
      const outcome = row.outcome ?? 'replied';
      sum.by_outcome[outcome] = (sum.by_outcome[outcome] ?? 0) + 1;
    }
    return sum;
  }
}
