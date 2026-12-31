// Pabrik kecil agar pemakaian API konsisten.
import { RiverPilot } from './client.js';
import { Harness } from './harness.js';

export function createClient(options = {}) {
  const rp = new RiverPilot(options);
  return { rp, api: rp, harness: new Harness(rp) };
}
