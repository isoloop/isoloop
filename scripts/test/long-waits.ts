// Loaded into every browser test when ISOLOOP_LONG_WAITS=1 (vitest.config.ts).
// `vi.waitFor` and `vi.waitUntil` give up after 1 second unless told otherwise,
// which is too short when a slow engine runs many files at once. Vitest has no
// setting for it, so here they wait 10 seconds. A limit the test gives stays:
// it can be what the test checks, such as "sooner than the 1 s interval".
import { vi } from 'vitest';

type Limit = number | { timeout?: number; interval?: number };

const longer = (limit: Limit = {}): Limit =>
  typeof limit === 'number' ? limit : { ...limit, timeout: limit.timeout ?? 10_000 };

const { waitFor, waitUntil } = vi;
vi.waitFor = (callback, limit) => waitFor(callback, longer(limit));
vi.waitUntil = (callback, limit) => waitUntil(callback, longer(limit));
