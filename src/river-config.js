import fs from 'node:fs';
import { riverConfigPath } from './paths.js';

const KEY_VALUE = /^([A-Za-z0-9_.-]+)\s*=\s*(.+)$/;
const PROVIDER_FIELDS = new Set(['id', 'name', 'baseUrl', 'api', 'auth']);
const SIGN_IN_SECTION = /^signIns\.(.+)$/;

function stripQuotes(value) {
  return value.replace(/^['"]|['"]$/g, '');
}

function handleSectionHeader(line, summary) {
  const isArray = line.startsWith('[[');
  const name = line.replace(/^\[+/, '').replace(/\]+$/, '').trim();
  if (isArray && name === 'providers') {
    const provider = { id: '', name: '', baseUrl: '', api: '', auth: '', ownedBy: [], exceptOwnedBy: [] };
    summary.providers.push(provider);
    return { section: 'providers-entry', provider };
  }
  if (name === 'providers') return { section: 'providers', provider: null };
  const signIn = SIGN_IN_SECTION.exec(name);
  if (signIn) {
    summary.signIns.push(signIn[1]);
    return { section: 'other', provider: null };
  }
  if (name.startsWith('providers.')) return { section: 'provider-nested', provider: null };
  return { section: name, provider: null };
}

export function readRiverConfigSummary(env = process.env, platform = process.platform) {
  const file = riverConfigPath(env, platform);
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw error;
  }
  const summary = { path: file, defaultModel: '', defaultWorkspace: '', providers: [], signIns: [], reviewModel: '' };
  let state = { section: '', provider: null };
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    if (line.startsWith('[')) {
      state = handleSectionHeader(line, summary);
      continue;
    }
    const match = KEY_VALUE.exec(line);
    if (!match) continue;
    const key = match[1];
    const value = stripQuotes(match[2]);
    if (state.section === '') {
      if (key === 'defaultModel') summary.defaultModel = value;
      if (key === 'defaultWorkspace') summary.defaultWorkspace = value;
    } else if (state.section === 'providers-entry' && state.provider && PROVIDER_FIELDS.has(key)) {
      state.provider[key] = value;
    } else if (state.section === 'review' && key === 'model') {
      summary.reviewModel = value;
    }
  }
  return summary;
}
