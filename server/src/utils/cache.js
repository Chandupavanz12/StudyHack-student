/**
 * Stampede-proof TTL cache with bounded size and in-flight promise coalescing.
 * When thousands of students request the same uncached endpoint simultaneously,
 * only 1 DB query executes and all callers share its result.
 */
export function createCoalescedCache(maxEntries = 1000) {
  const store = new Map();
  const inFlight = new Map();

  function get(key) {
    const hit = store.get(key);
    if (!hit) return null;
    if (Date.now() > hit.exp) {
      store.delete(key);
      return null;
    }
    return hit.val;
  }

  function set(key, val, ttlMs) {
    if (store.size >= maxEntries) {
      const oldestKey = store.keys().next().value;
      if (oldestKey !== undefined) store.delete(oldestKey);
    }
    store.set(key, { val, exp: Date.now() + ttlMs });
  }

  async function getOrSet(key, ttlMs, loader) {
    const cached = get(key);
    if (cached !== null) return cached;

    if (inFlight.has(key)) {
      return inFlight.get(key);
    }

    const promise = (async () => {
      try {
        const val = await loader();
        set(key, val, ttlMs);
        return val;
      } finally {
        inFlight.delete(key);
      }
    })();

    inFlight.set(key, promise);
    return promise;
  }

  function clear(prefix = '') {
    if (!prefix) {
      store.clear();
      return;
    }
    for (const k of store.keys()) {
      if (String(k).startsWith(prefix)) store.delete(k);
    }
  }

  return { get, set, getOrSet, clear };
}
