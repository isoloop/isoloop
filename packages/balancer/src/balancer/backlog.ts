import type { Bisect } from './bisect';
import {
  backlogNow,
  isQuarantine,
  movable,
  offender,
  POOLS,
  QUARANTINE,
  type Member,
} from './members';
import type { Moves } from './moves';
import type { Pools } from './pools';
import { BACKLOG_WINDOW_MS, type Settings } from './settings';
import type { ManifestLike } from './types';

/** Moves members whose reported backlog keeps rising. */
export type Backlog = {
  /** One decision, at `t`. */
  backlogs: (t: number) => void;
};

export function createBacklog<M extends ManifestLike>(
  pools: Pools<M>,
  moves: Moves<M>,
  bisect: Bisect,
  { windowMs, headroom }: Settings,
): Backlog {
  const {
    members,
    membersOf,
    loadOf,
    poolLoad,
    ownPools,
    roomForPool,
    freshName,
    recentlySpiked,
    starved,
  } = pools;
  const { inBudget, move, behind } = moves;

  /** The last backlog move: rising is judged only on reports after it. */
  let lastBacklogMoveAt = -Infinity;

  /**
   * Rising (M3i; two windows since M3j): the latest fresh report is above 0
   * and higher than one taken at least a window before it, which is itself
   * higher than one taken at least a window before that, all since it last
   * moved and since the last backlog move. A queue at a steady rate that
   * jumps once and holds isn't falling behind.
   */
  const rising = (m: Member<M>, t: number): boolean => {
    const latest = m.backlog;
    if (backlogNow(m, t) === undefined || !latest || latest.value <= 0) return false;
    const before = (at: number) =>
      m.backlogs.findLast((b) => b.at >= lastBacklogMoveAt && b.at <= at - BACKLOG_WINDOW_MS);
    const mid = before(latest.at);
    if (mid === undefined || latest.value <= mid.value) return false;
    const early = before(mid.at);
    return early !== undefined && mid.value > early.value;
  };

  /**
   * Somewhere with more CPU for `m` (M3i): a pool of its own if the cap
   * allows, else the balancer's pool with the least load that stays under
   * `headroom` with it and has less load than its own pool-mates.
   */
  const roomier = (m: Member<M>): string | undefined => {
    if (roomForPool()) return freshName(POOLS, 1);
    const load = loadOf(m) ?? 0;
    const mates = poolLoad(m.pool) - load;
    return ownPools()
      .filter((n) => n !== m.pool && !recentlySpiked(n))
      .map((n) => ({ n, load: poolLoad(n) }))
      .filter((c) => c.load + load < headroom && c.load < mates)
      .toSorted((a, b) => a.load - b.load)[0]?.n;
  };

  /**
   * Makes room for a backlog (M3j): the quarantine pool beyond the first
   * with the fewest members folds into the first, all of it, which frees
   * its worker. Only like into like: offenders into a first quarantine that
   * holds only offenders (or none), or members that never offended into one
   * that holds none, such as a bisect's two halves meeting again. Anyone
   * who hasn't offended never joins an offender (decision 3). A bisect
   * whose halves meet ends. False when there's no such pool.
   */
  const fold = (): boolean => {
    const first = membersOf(QUARANTINE);
    const fits = (here: Member<M>[]): boolean =>
      here.every(offender) ? first.every(offender) : !here.some(offender) && !first.some(offender);
    const extra = [...new Set([...members.values()].map((m) => m.pool))]
      .filter((n) => isQuarantine(n) && n !== QUARANTINE)
      .map((n) => ({ n, here: membersOf(n) }))
      .filter((c) => c.here.length > 0 && c.here.every(movable) && fits(c.here))
      .toSorted((a, b) => a.here.length - b.here.length)[0];
    if (!extra) return false;
    for (const m of extra.here) {
      if (bisect.moved(m.manifest.id)) bisect.end();
      move(m, QUARANTINE, 'room', m.state);
    }
    return true;
  };

  /**
   * Backlog (M3i): of the members whose backlog is rising, the one in the
   * busiest pool (the heaviest there first) moves somewhere with more CPU;
   * one move per fresh window across the balancer, so members of one
   * consumer group move one at a time. One that can't get more CPU is
   * `behind`, unless a quarantine beyond the first holds the worker it
   * needs: that one folds into the first, and the move follows once its
   * worker has stopped (M3j).
   */
  const backlogs = (t: number): void => {
    const up = [...members.values()].filter((m) => {
      const r = m.state === 'placed' && !isQuarantine(m.pool) && rising(m, t);
      if (r) m.risingAt = t;
      // `behind` for a bisect with nowhere to go lasts while that does.
      else if (t - m.stuckAt >= windowMs) m.behind = false;
      return r;
    });
    const order = up.toSorted(
      (a, b) => poolLoad(b.pool) - poolLoad(a.pool) || (loadOf(b) ?? 0) - (loadOf(a) ?? 0),
    );
    for (const m of order) {
      if (!movable(m) || !inBudget(m)) continue;
      const shared = membersOf(m.pool).length >= 2;
      const to = shared ? roomier(m) : undefined;
      if (to === undefined) {
        if (shared) {
          starved(t);
          if (fold()) return;
        }
        behind(m, t);
        continue;
      }
      m.atCap = false;
      lastBacklogMoveAt = t;
      move(m, to, 'backlog', 'placed');
      return;
    }
  };

  return { backlogs };
}
