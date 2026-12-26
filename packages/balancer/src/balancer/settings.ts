import type { BalancerOptions } from './types';

/**
 * `busyMs` is approximate: shared framework work is split between members and
 * promise continuations go unattributed. When the members' busy time explains
 * less than this share of the interval, the lag isn't pinned on the busiest
 * member; the balancer bisects instead, as on a kill.
 */
export const ATTRIBUTED_PCT = 50;

/**
 * Backlog (M3i): a reported backlog higher at the end of this window than at
 * its start, and above 0, is rising. After a backlog move, the next one waits
 * for a whole fresh window: that's the cooldown.
 */
export const BACKLOG_WINDOW_MS = 10_000;
/** A report older than this is no signal. */
export const STALE_MS = 10_000;

/** Packing back (M3i): quiet this long. */
export const PACK_STEADY_MS = 60_000;

const defaultMaxWorkers = (): number => {
  const nav: { hardwareConcurrency?: number } | undefined = Reflect.get(globalThis, 'navigator');
  const cores = nav?.hardwareConcurrency ?? 4;
  return Math.max(2, cores - 2);
};

/** The options, with a default for each one the app left out. */
export type Settings = {
  maxWorkers: number;
  /** A lag above this in one beat is a spike. */
  spikeLag: number;
  /** A median lag above this over a window is sustained. */
  sustainedLag: number;
  windowMs: number;
  /** A pool takes a member only if its load stays under this with it. */
  headroom: number;
  /** The first offence's quiet window. */
  steadyMs: number;
  maxReturns: number;
};

export const settingsOf = (opts: BalancerOptions): Settings => ({
  maxWorkers: Math.max(1, opts.maxWorkers ?? defaultMaxWorkers()),
  spikeLag: opts.spike?.lagMs ?? 100,
  sustainedLag: opts.sustained?.lagMs ?? 50,
  windowMs: opts.sustained?.forMs ?? 3000,
  headroom: opts.headroom?.loadPct ?? 60,
  steadyMs: opts.quarantine?.steadyMs ?? 30_000,
  maxReturns: opts.quarantine?.maxReturns ?? 3,
});
