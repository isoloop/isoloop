// A contracts module for E2E tests, served from the isolate origin with CORS.
// Built by hand: the bus worker only checks the contracts() brand.

/** @param {(v: unknown) => boolean} ok */
const schema = (ok) => ({
  '~standard': {
    version: 1,
    vendor: 'e2e',
    validate: (/** @type {unknown} */ value) =>
      ok(value) ? { value } : { issues: [{ message: 'bad value', path: [] }] },
  },
});

export const notes = {
  name: 'notes.v1',
  schema: schema((v) => typeof v === 'string'),
  retention: { kind: 'last-n', n: 100 },
};

/** What the headless isolate reports about itself (isolation suite). */
export const headless = {
  name: 'headless.v1',
  schema: schema((v) => typeof v === 'object' && v !== null),
  retention: { kind: 'last-n', n: 100 },
};

/** A persistent topic, kept in the origin's OPFS (durable suite, M2b). */
export const saved = {
  name: 'saved.v1',
  schema: schema((v) => typeof v === 'number'),
  retention: { kind: 'last-n', n: 100_000 },
  durability: 'persistent',
};

/** Input for the pools suite (M2c): numbers each member reads from `committed`. */
export const feed = {
  name: 'feed.v1',
  schema: schema((v) => typeof v === 'number'),
  retention: { kind: 'last-n', n: 1000 },
};

/** What each pool-suite member reports: id, start instance, values seen. */
export const pooled = {
  name: 'pooled.v1',
  schema: schema((v) => typeof v === 'object' && v !== null),
  retention: { kind: 'last-n', n: 10_000 },
};

/** Keyed numbers for the watchers suite (M8 Watchers W1), in memory. */
export const watched = {
  name: 'watched.v1',
  schema: schema((v) => typeof v === 'number'),
  retention: { kind: 'last-n', n: 40 },
};

/** The same, persistent: it comes back from disk after a bus restart. */
export const watchedSaved = {
  name: 'watched-saved.v1',
  schema: schema((v) => typeof v === 'number'),
  retention: { kind: 'last-n', n: 40 },
  durability: 'persistent',
};

/** What the watcher isolate reports: its instance, the topic, and its view. */
export const watchView = {
  name: 'watch-view.v1',
  schema: schema((v) => typeof v === 'object' && v !== null),
  retention: { kind: 'last-n', n: 10_000 },
};

/**
 * Hangs the bus worker (bus-restart suite): the value is the `Date.now()` its
 * schema spins until.
 */
export const stall = {
  name: 'stall.v1',
  schema: schema((v) => {
    if (typeof v !== 'number') return false;
    for (;;) if (Date.now() >= v) return true;
  }),
  retention: { kind: 'last-n', n: 10 },
};

const topics = [notes, headless, saved, feed, pooled, watched, watchedSaved, watchView, stall];

export default {
  '~isoloop': 'contracts',
  topics,
  get: (/** @type {string} */ name) => topics.find((t) => t.name === name),
};
