// Loaded into every browser test when ISOLOOP_LONG_WAITS=1 (vitest.config.ts).
// `vi.waitFor` and `vi.waitUntil` give up after 1 second unless told otherwise,
// which is too short when a slow engine runs many files at once. Vitest has no
// setting for it, so both wait five times as long here, and at least 10 seconds.
import { vi } from 'vitest';

type Limit = number | { timeout?: number; interval?: number };

const longer = (limit: Limit = {}): { timeout: number; interval?: number } => {
  const given = typeof limit === 'number' ? { timeout: limit } : limit;
  return { ...given, timeout: Math.max((given.timeout ?? 1000) * 5, 10_000) };
};

const { waitFor, waitUntil } = vi;
vi.waitFor = (callback, limit) => waitFor(callback, longer(limit));
vi.waitUntil = (callback, limit) => waitUntil(callback, longer(limit));
