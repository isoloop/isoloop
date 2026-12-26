import { backlogNow, isOurs, movable, type Member } from './members';
import type { Moves } from './moves';
import type { Pools } from './pools';
import { PACK_STEADY_MS } from './settings';
import type { ManifestLike } from './types';

/** Into a pool that stays under `PACK_PCT` with it, one every `PACK_EVERY_MS`. */
const PACK_PCT = 40;
const PACK_EVERY_MS = 60_000;

/** Empties quiet pools into others, to free their workers. */
export type Packing = {
  /** One decision, at `t`. */
  pack: (t: number) => void;
};

export function createPacking<M extends ManifestLike>(pools: Pools<M>, moves: Moves<M>): Packing {
  const { pool, inPool, loadOf, poolLoad, ownPools, recentlySpiked } = pools;
  const { inBudget, move } = moves;

  let lastPackAt = -Infinity;
  /** A pool being emptied into another by packing, one member at a time (M3j). */
  let merging: { from: string; into: string } | undefined;

  /**
   * Its backlog rose over the last `PACK_STEADY_MS` (M3j): the latest fresh
   * report is higher than the one at or just before the window's start (or
   * the oldest since it moved, when it hasn't reported that long). A
   * queue that holds steady while work arrives doesn't count, nor does a
   * stale report or none.
   */
  const roseLately = (m: Member<M>, t: number): boolean => {
    const latest = backlogNow(m, t);
    if (latest === undefined) return false;
    // The report at or just before the window's start, or the oldest one since it moved.
    const start =
      m.backlogHistory.findLast((b) => b.at <= t - PACK_STEADY_MS) ?? m.backlogHistory[0];
    return start !== undefined && latest > start.value;
  };

  /**
   * Packing back (M3i; whole pools since M3j): the lightest pool whose
   * members have all been quiet for `PACK_STEADY_MS` empties into the
   * fullest other pool that stays under `PACK_PCT` with all of it, one
   * member per pack, which frees its worker once the last one is in. A merge
   * that has started is finished first. Never a pool with a member on hold,
   * out of budget, whose backlog rose over the window (M3j), or a
   * quarantine; never into a pool that's moving or whose members' backlog
   * rose.
   */
  const pack = (t: number): void => {
    if (t - lastPackAt < PACK_EVERY_MS) return;
    const quiet = (since: number): boolean => t - since >= PACK_STEADY_MS;
    const steady = (m: Member<M>): boolean =>
      quiet(Math.max(m.arrivedAt, m.lastSpikeAt, m.spikeNotedAt, pool(m.pool).troubleAt)) &&
      !roseLately(m, t);
    const packable = (m: Member<M>): boolean =>
      m.state === 'placed' && movable(m) && inBudget(m) && loadOf(m) !== undefined && steady(m);
    const sources = ownPools()
      .filter((n) => isOurs(n))
      .map((n) => ({ n, all: inPool(n), load: poolLoad(n) }))
      .filter((c) => c.all.length > 0 && c.all.every(packable))
      // The merge already under way first, then the lightest.
      .toSorted(
        (a, b) => Number(b.n === merging?.from) - Number(a.n === merging?.from) || a.load - b.load,
      );
    for (const from of sources) {
      const into = ownPools()
        .filter((n) => n !== from.n && isOurs(n) && !recentlySpiked(n) && quiet(pool(n).troubleAt))
        // Not into a pool that's busy moving, or whose members' work is piling up.
        .filter((n) => inPool(n).every((o) => o.state !== 'moving' && !roseLately(o, t)))
        .map((n) => ({ n, load: poolLoad(n) }))
        .filter((c) => c.load + from.load < PACK_PCT)
        .toSorted(
          (a, b) =>
            Number(b.n === merging?.into) - Number(a.n === merging?.into) || b.load - a.load,
        )[0];
      if (!into) continue;
      const m = from.all.toSorted((a, b) => (loadOf(a) ?? 0) - (loadOf(b) ?? 0))[0];
      if (!m) continue;
      lastPackAt = t;
      merging = from.all.length > 1 ? { from: from.n, into: into.n } : undefined;
      move(m, into.n, 'pack', 'placed');
      return;
    }
  };

  return { pack };
}
