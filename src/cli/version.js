import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const PACKAGE_FILE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'package.json');
const FALLBACK_VERSION = '0.0.0';

function readVersion() {
  try {
    const parsed = JSON.parse(readFileSync(PACKAGE_FILE, 'utf8'));
    return typeof parsed?.version === 'string' && parsed.version ? parsed.version : FALLBACK_VERSION;
  } catch {
    return FALLBACK_VERSION;
  }
}

export const VERSION = readVersion();
