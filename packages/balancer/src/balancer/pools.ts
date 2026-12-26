import {
  average,
  isOurs,
  isQuarantine,
  live,
  now,
  POOLS,
  QUARANTINE,
  type Member,
  type Pool,
} from './members';
import { BACKLOG_WINDOW_MS, STALE_MS, type Settings } from './settings';
import type { KernelLike, ManifestLike } from './types';

/** Who is in which pool, how loaded each one is, and where there's room. */
export type Pools<M extends ManifestLike> = {
  /** Every isolate the balancer placed, by id. */
  members: Map<string, Member<M>>;
  /** A pool's record, made on first use. */
  pool: (name: string) => Pool<M>;
  inPool: (name: string) => Member<M>[];
  membersOf: (name: string) => Member<M>[];
  /** A pool's membership changed: its lag is measured afresh. */
  changed: (name: string) => void;
  reportedOf: (m: Member<M>, t: number) => number | undefined;
  loadOf: (m: Member<M>) => number | undefined;
  poolLoad: (name: string) => number;
  /** Its lag covers a full window since its membership last changed. */
  windowFull: (name: string) => boolean;
  ownWorkers: () => number;
  ownPools: () => string[];
  roomForPool: () => boolean;
  roomForQuarantine: () => boolean;
  freshName: (prefix: string, first: number) => string;
  recentlySpiked: (name: string) => boolean;
  target: (load: number, except?: string) => { pool: string; atCap: boolean } | undefined;
  /** A member whose backlog is rising found no room in a shared pool at `t`. */
  starved: (t: number) => void;
};

export function createPools<M extends ManifestLike>(
  kernel: KernelLike<M>,
  { maxWorkers, windowMs, headroom, steadyMs }: Settings,
): Pools<M> {
  const members = new Map<string, Member<M>>();
  const pools = new Map<string, Pool<M>>();

  const pool = (name: string): Pool<M> => {
    let p = pools.get(name);
    if (!p) {
      p = {
        lags: [],
        beatAt: undefined,
        beat: [],
        since: now(),
        watch: false,
        troubleAt: -Infinity,
        spikeNotedAt: -Infinity,
      };
      pools.set(name, p);
    }
    return p;
  };

  /** Its members, moving ones included: the ones a pack has to move to empty it (M3j). */
  const inPool = (name: string): Member<M>[] =>
    [...members.values()].filter((m) => m.pool === name && m.state !== 'failed');

  const membersOf = (name: string): Member<M>[] =>
    [...members.values()].filter((m) => m.pool === name && live(m));

  const changed = (name: string): void => {
    const p = pool(name);
    p.lags = [];
    p.beatAt = undefined;
    p.beat = [];
    p.since = now();
  };

  /**
   * The app's reported busy time (M3j) as a share of one core: the running
   * total's difference over about a window, from a fresh report back to one
   * taken at least 90 % of a window before it.
   */
  const reportedOf = (m: Member<M>, t: number): number | undefined => {
    const latest = m.busyReports.at(-1);
    if (!latest || t - latest.at > STALE_MS) return undefined;
    const start = m.busyReports.findLast((r) => r.at <= latest.at - windowMs * 0.9);
    if (!start) return undefined;
    const ms = latest.at - start.at;
    return Math.min(100, ((latest.total - start.total) / ms) * 100);
  };

  /** The beats' and the report's measures over the last window, whichever is larger. */
  const measured = (m: Member<M>, t: number): number | undefined => {
    const beat = average(m.beats, windowMs, t);
    const reported = reportedOf(m, t);
    if (beat === undefined) return reported;
    return reported === undefined ? beat : Math.max(beat, reported);
  };

  /** Measured load over the last window, or the last one known. */
  const loadOf = (m: Member<M>): number | undefined => measured(m, now()) ?? m.knownLoad;

  const poolLoad = (name: string): number =>
    membersOf(name).reduce((s, m) => s + (loadOf(m) ?? 0), 0);

  const windowFull = (name: string): boolean => {
    const p = pool(name);
    const last = p.lags.at(-1);
    return last !== undefined && last.at - p.since >= windowMs;
  };

  /**
   * Workers counted against `maxWorkers`: the balancer's pools and any
   * quarantine worker beyond the first, which is allowed on top. Workers the
   * app runs itself don't count (ADR 0017, amended). A pool a move has
   * claimed counts before its worker runs (M3j), so two moves in one
   * decision can't each take the last worker.
   */
  const ownWorkers = (): number => {
    const names = new Set(
      kernel
        .pools()
        .filter((p) => p.running && isOurs(p.name))
        .map((p) => p.name),
    );
    for (const m of members.values()) if (m.state !== 'failed') names.add(m.pool);
    names.delete(QUARANTINE);
    return [...names].filter((n) => isOurs(n)).length;
  };

  const ownPools = (): string[] =>
    [
      ...new Set([...members.values()].filter((m) => m.state !== 'failed').map((m) => m.pool)),
    ].filter((n) => !isQuarantine(n));

  /** Room for one more worker of the balancer's own. */
  const roomForPool = (): boolean => ownWorkers() + 1 <= maxWorkers;

  /**
   * When a member whose backlog is rising last found no room in a shared
   * pool (M3j). For a window after, a worker that frees up is its: no new
   * quarantine pool takes it.
   */
  let starvedAt = -Infinity;
  const starving = (): boolean => now() - starvedAt < BACKLOG_WINDOW_MS;

  /** Room for a quarantine pool beyond the first: under the cap, and no backlog waiting (M3j). */
  const roomForQuarantine = (): boolean => roomForPool() && !starving();

  const freshName = (prefix: string, first: number): string => {
    const taken = new Set(kernel.pools().map((p) => p.name));
    for (const m of members.values()) taken.add(m.pool);
    for (let n = first; ; n++) {
      const name = `${prefix}-${n}`;
      if (!taken.has(name)) return name;
    }
  };

  const recentlySpiked = (name: string): boolean =>
    membersOf(name).some((m) => now() - m.lastSpikeAt < steadyMs);

  /**
   * Where an isolate with `load` goes (Q7′): the auto pool with the most room
   * that stays under `headroom` with it, else a new pool if the cap allows,
   * else the least-loaded auto pool, flagged at the cap. `undefined` when
   * there's nowhere better than `except`.
   */
  const target = (load: number, except?: string): { pool: string; atCap: boolean } | undefined => {
    const candidates = ownPools()
      .filter((n) => n !== except && !recentlySpiked(n))
      .map((n) => ({ n, load: poolLoad(n) }))
      .filter((c) => c.load + load < headroom)
      .toSorted((a, b) => a.load - b.load);
    const best = candidates[0];
    if (best) return { pool: best.n, atCap: false };
    if (ownPools().length === 0 || roomForPool())
      return { pool: freshName(POOLS, 1), atCap: false };
    if (except !== undefined) return undefined;
    const least = ownPools()
      .map((n) => ({ n, load: poolLoad(n) }))
      .toSorted((a, b) => a.load - b.load)[0];
    return least ? { pool: least.n, atCap: true } : { pool: freshName(POOLS, 1), atCap: true };
  };

  return {
    members,
    pool,
    inPool,
    membersOf,
    changed,
    reportedOf,
    loadOf,
    poolLoad,
    windowFull,
    ownWorkers,
    ownPools,
    roomForPool,
    roomForQuarantine,
    freshName,
    recentlySpiked,
    target,
    starved(t) {
      starvedAt = t;
    },
  };
}
