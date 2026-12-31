import crypto from 'node:crypto';

export function randomId(bytes = 12) {
  return crypto.randomBytes(bytes).toString('hex');
}
