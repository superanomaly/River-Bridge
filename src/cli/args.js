import { UsageError } from '../errors.js';

export const EFFORT_VALUES = Object.freeze(['low', 'medium', 'high', 'max']);

const GLOBAL_VALUE_FLAGS = Object.freeze(['--exe', '--config', '--target']);
const GLOBAL_BOOLEAN_FLAGS = Object.freeze({ '--json': 'json', '--no-color': ['color', false], '--color': ['color', true] });

export function parseOpts(tokens, { flags = [], values = [], aliases = {} } = {}) {
  const out = { _: [] };
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token === '--') {
      out._.push(...tokens.slice(i + 1));
      break;
    }
    if (token === '-h') {
      out.help = true;
      continue;
    }
    if (token.startsWith('--')) {
      let name = token.slice(2);
      let value;
      const eq = name.indexOf('=');
      if (eq >= 0) {
        value = name.slice(eq + 1);
        name = name.slice(0, eq);
      }
      if (aliases[name]) name = aliases[name];
      if (flags.includes(name)) {
        out[name] = true;
        continue;
      }
      if (values.includes(name)) {
        if (value === undefined) value = tokens[++i];
        if (value === undefined) throw new UsageError(`option --${name} requires a value`);
        out[name] = name in out ? [].concat(out[name], value) : value;
        continue;
      }
      throw new UsageError(`unknown option: --${name}`);
    }
    if (token.startsWith('-') && token.length > 1 && !/^-\d/.test(token)) {
      const short = token.slice(1);
      const mapped = aliases[short];
      if (mapped && values.includes(mapped)) {
        const value = tokens[++i];
        if (value === undefined) throw new UsageError(`option -${short} requires a value`);
        out[mapped] = value;
        continue;
      }
      if (mapped && flags.includes(mapped)) {
        out[mapped] = true;
        continue;
      }
      throw new UsageError(`unknown option: -${short}`);
    }
    out._.push(token);
  }
  return out;
}

export function makeOptions(argv = []) {
  const opts = { json: false, color: undefined };
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === '--') {
      rest.push(...argv.slice(i));
      break;
    }
    if (token in GLOBAL_BOOLEAN_FLAGS) {
      const mapping = GLOBAL_BOOLEAN_FLAGS[token];
      if (Array.isArray(mapping)) opts[mapping[0]] = mapping[1];
      else opts[mapping] = true;
      continue;
    }
    const name = GLOBAL_VALUE_FLAGS.find((flag) => token === flag || token.startsWith(`${flag}=`));
    if (name) {
      if (token === name) {
        const value = argv[++i];
        if (value === undefined) throw new UsageError(`${name} requires a value`);
        opts[name.slice(2)] = value;
      } else {
        opts[name.slice(2)] = token.slice(token.indexOf('=') + 1);
      }
      continue;
    }
    rest.push(token);
  }
  return { opts, rest };
}

export function parseFields(tokens = []) {
  const fields = {};
  for (const token of tokens) {
    const jsonAt = token.indexOf(':=');
    const plainAt = token.indexOf('=');
    if (jsonAt > 0 && (plainAt === -1 || jsonAt <= plainAt)) {
      fields[token.slice(0, jsonAt)] = tryJson(token.slice(jsonAt + 2));
    } else if (plainAt > 0) {
      fields[token.slice(0, plainAt)] = token.slice(plainAt + 1);
    } else {
      fields[token] = true;
    }
  }
  return fields;
}

function tryJson(raw) {
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

export function coerceConfigValue(raw) {
  const value = String(raw);
  if (value === 'true') return true;
  if (value === 'false') return false;
  if (value === 'null') return null;
  if (value.trim() !== '' && Number.isFinite(Number(value))) return Number(value);
  return value;
}

export function checkEffort(effort) {
  if (effort === undefined || effort === null || effort === '') return undefined;
  const value = String(effort).toLowerCase();
  if (!EFFORT_VALUES.includes(value)) throw new UsageError(`effort must be one of: ${EFFORT_VALUES.join(', ')} (got: ${effort})`);
  return value;
}

export function needThread(value, what = 'thread') {
  if (!value) throw new UsageError(`${what} is required`);
  return String(value);
}
