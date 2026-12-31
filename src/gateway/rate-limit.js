const WINDOW_MS = 60_000;
const MAX_TRACKED_CLIENTS = 10_000;
const MS_PER_SECOND = 1000;

export function createRateLimiter({ limitPerMin = 0, maxClients = MAX_TRACKED_CLIENTS, clock = () => Date.now() } = {}) {
  const limit = Number(limitPerMin) > 0 ? Number(limitPerMin) : 0;
  const buckets = new Map();
  return {
    check(clientKey) {
      if (!limit) return { ok: true };
      const now = clock();
      const hits = (buckets.get(clientKey) ?? []).filter((at) => now - at < WINDOW_MS);
      if (hits.length >= limit) {
        buckets.set(clientKey, hits);
        const retryAfter = Math.max(1, Math.ceil((hits[0] + WINDOW_MS - now) / MS_PER_SECOND));
        return { ok: false, retryAfter };
      }
      hits.push(now);
      buckets.set(clientKey, hits);
      if (buckets.size > maxClients) buckets.clear();
      return { ok: true };
    },
  };
}
