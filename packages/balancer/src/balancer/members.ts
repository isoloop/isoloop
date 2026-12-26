import { STALE_MS } from './settings';
import type { BalancerEvents, MoveReason, PlacementState } from './types';

/** Pool names: `balancer-1`, `balancer-2`…, reserved by the host for the balancer. */
export const POOLS = 'balancer';
/** The quarantine, and `-2`, `-3`… for suspects given a worker of their own. */
export const QUARANTINES = 'balancer-quarantine';
export const QUARANTINE: string = `${QUARANTINES}-1`;

export const now = (): number => performance.now();

export type Beat = { at: number; busy: number; dur: number };

export type Lag = { at: number; lagMs: number };

export type Member<M> = {
  manifest: M;
  pool: string;
  state: PlacementState;
  beats: Beat[];
  lastBeatAt: number | undefined;
  /** The last load measured over a full window, or the stored one. */
  knownLoad: number | undefined;
  savedLoad: number | undefined;
  /** Times sent to quarantine for misbehaving (spike, crash, bisect culprit). */
  offences: number;
  /** When it last entered quarantine, or `-Infinity`. */
  quarantinedAt: number;
  /** When it last left quarantine or lost an offence: the start of its next quiet window outside (M3j). */
  decayAt: number;
  /** When a spike or crash that counted was last put on it, or `-Infinity`. */
  lastSpikeAt: number;
  /** A first spike, only noted: a second within `SPIKE_REPEAT_MS` counts (M3i). */
  spikeNotedAt: number;
  holds: number;
  atCap: boolean;
  /** When it last started running in its current pool. */
  arrivedAt: number;
  /** Times of its moves, for the budget. */
  moveTimes: number[];
  /**
   * Started in the quarantine because it was never measured, and hasn't moved
   * or offended since (M3j): its way out is free of the move budget.
   */
  unmeasured: boolean;
  /** Set by `move`: reported as `arrived` on its first beat in the new pool. */
  arrival?: { from: string; to: string; reason: MoveReason; at: number };
  /** Backlog reports since it last moved, oldest first; and the latest one. */
  backlogs: { at: number; value: number }[];
  backlog: { at: number; value: number } | undefined;
  /** Backlog reports over the last `PACK_STEADY_MS` and one before, for packing (M3j). */
  backlogHistory: { at: number; value: number }[];
  /** The app's `busyMs` totals since it last moved, oldest first (M3j). */
  busyReports: { at: number; total: number }[];
  /** When its backlog was last seen rising. */
  risingAt: number;
  /** When a bisect its pool needed last had no quarantine pool free (M3j). */
  stuckAt: number;
  /** Rising with nowhere to go, as of the last decision. */
  behind: boolean;
  /** When `behind` was last emitted: at most every `BEHIND_REPEAT_MS`, whatever happens between. */
  behindAt: number;
  /** While `moving`: settles once the kernel has stopped the old copy. */
  stopping?: Promise<void>;
};

export type Pool<M> = {
  /** Lag samples since the pool's membership last changed. */
  lags: Lag[];
  /** When the pool's latest beat arrived, and the members it reported. */
  beatAt: number | undefined;
  beat: Member<M>[];
  /** When the membership last changed: a full window must follow before it moves anyone. */
  since: number;
  /** A member moved out: its next full window must show the lag fell, or the next-heaviest goes too. */
  watch: boolean;
  /** When it was last lagging or full. */
  troubleAt: number;
  /** A first unexplained spike, only noted (M3i). */
  spikeNotedAt: number;
};

/** Tells the app's listeners of an event. */
export type Emit = <E extends keyof BalancerEvents>(event: E, e: BalancerEvents[E]) => void;

export const median = (xs: number[]): number => {
  const s = xs.toSorted((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 === 1 ? (s[mid] ?? 0) : ((s[mid - 1] ?? 0) + (s[mid] ?? 0)) / 2;
};

export const isQuarantine = (pool: string): boolean => pool.startsWith(`${QUARANTINES}-`);

/** Offended at least once, and not yet forgiven (decision 5). */
export const offender = (m: { offences: number }): boolean => m.offences > 0;

export const isOurs = (pool: string): boolean => pool.startsWith(`${POOLS}-`);

/** Load as a share of one core over `beats`, if they cover at least 90 % of `windowMs`. */
export const average = (beats: Beat[], windowMs: number, t: number): number | undefined => {
  const recent = beats.filter((b) => b.at > t - windowMs);
  const dur = recent.reduce((s, b) => s + b.dur, 0);
  if (dur < windowMs * 0.9) return undefined;
  const busy = recent.reduce((s, b) => s + b.busy, 0);
  return Math.min(100, (busy / dur) * 100);
};

/** Running in its pool: not mid-move, and not given up on by the kernel. */
export const live = <M>(m: Member<M>): boolean => m.state !== 'moving' && m.state !== 'failed';

export const movable = <M>(m: Member<M>): boolean => live(m) && m.holds === 0;

/** The latest report, if fresh. */
export const backlogNow = <M>(m: Member<M>, t: number): number | undefined =>
  m.backlog && t - m.backlog.at <= STALE_MS ? m.backlog.value : undefined;

/** Drops the beats that left the window ending at `at`. */
export const trim = (beats: Beat[], windowMs: number, at: number): void => {
  const cut = at - windowMs;
  while ((beats[0]?.at ?? Infinity) <= cut) beats.shift();
};
