/** In-memory response cache with TTL. */
export function createCache({ ttlMs = 60_000, now = Date.now } = {}) {
  const entries = new Map();
  return {
    /** Return the cached JSON value for `key`, or call `loader()` and cache its result. */
    async fetchJson(key, loader) {
      const hit = entries.get(key);
      if (hit && hit.expires > now()) return hit.value;
      const value = await loader();
      entries.set(key, { value, expires: now() + ttlMs });
      return value;
    },
    clear() {
      entries.clear();
    },
  };
}
