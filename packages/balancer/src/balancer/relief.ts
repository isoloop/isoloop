import type { Bisect } from './bisect';
import { isQuarantine, median, movable, POOLS, QUARANTINES, type Member } from './members';
import type { Moves } from './moves';
import type { Pools } from './pools';
import { ATTRIBUTED_PCT, type Settings } from './settings';
import type { ManifestLike, MoveReason } from './types';

/**
 * A pool whose members' busy time adds up to this share of a core over the
 * window is full (Q15), whatever its lag: work that yields often keeps the lag
 * low while the members starve each other. Placement stops adding at
 * `headroom` (60 by default); moving starts here, and the gap is the
 * hysteresis.
 */
const FULL_PCT = 80;

/** Moves members out of pools that lag or are full. */
export type Relief = {
  /** One decision, at `t`. */
  relieve: (t: number) => void;
};

export function createRelief<M extends ManifestLike>(
  pools: Pools<M>,
  moves: Moves<M>,
  bisect: Bisect,
  { maxWorkers, sustainedLag, headroom }: Settings,
): Relief {
  const {
    members,
    pool,
    membersOf,
    loadOf,
    poolLoad,
    windowFull,
    ownWorkers,
    ownPools,
    roomForQuarantine,
    freshName,
    recentlySpiked,
  } = pools;
  const { inBudget, move } = moves;

  /**
   * The moves that would bring pool `name` back under (M3i): the heaviest
   * candidates in turn, each to where the placement rule finds room given
   * the moves before it, until the pool's load is predicted under the line,
   * `FULL_PCT` for a full pool or `headroom` for a lagging one. Returns the
   * first of them, or `undefined` when no such set of moves exists.
   */
  const relief = (
    name: string,
    candidates: Member<M>[],
    busy: number,
    lagging: boolean,
  ): { member: Member<M>; to: string } | undefined => {
    const line = lagging ? headroom : FULL_PCT;
    const added = new Map<string, number>();
    let fresh = 0;
    let left = busy;
    let first: { member: Member<M>; to: string } | undefined;
    for (const m of candidates) {
      if (left < line) break;
      const load = loadOf(m) ?? 0;
      const into = [...new Set([...ownPools(), ...added.keys()])]
        .filter((n) => n !== name && !recentlySpiked(n))
        .map((n) => ({ n, load: poolLoad(n) + (added.get(n) ?? 0) }))
        .filter((c) => c.load + load < headroom)
        .toSorted((a, b) => a.load - b.load)[0];
      let to: string | undefined;
      if (into) to = into.n;
      else if (ownWorkers() + fresh + 1 <= maxWorkers) {
        to = fresh === 0 ? freshName(POOLS, 1) : `${POOLS}-new-${fresh}`;
        fresh++;
      }
      if (to === undefined) continue;
      added.set(to, (added.get(to) ?? 0) + load);
      left -= load;
      first ??= { member: m, to };
    }
    return left < line ? first : undefined;
  };

  /**
   * Sustained (Q6′, Q18) or full (Q15): the heaviest member moves
   * somewhere with room. After a move out, the same check on the pool's
   * next full window is the follow-up: if the pool is still over, the
   * next-heaviest goes too. A move is made only when the moves it starts
   * are predicted to bring the pool back under (M3i): no restart for a
   * move that can't end the trouble.
   */
  const relieve = (t: number): void => {
    for (const name of new Set([...members.values()].map((m) => m.pool))) {
      const here = membersOf(name);
      if (!windowFull(name)) continue;
      const p = pool(name);
      const lagging = median(p.lags.map((l) => l.lagMs)) > sustainedLag;
      const busy = here.reduce((sum, m) => sum + (loadOf(m) ?? 0), 0);
      // The quarantine is never "full": it holds suspects, and its own split below is by lag.
      const full = !isQuarantine(name) && busy >= FULL_PCT;
      if (!lagging && !full) {
        p.watch = false;
        continue;
      }
      p.troubleAt = t;
      if (here.length < 2) continue;
      if (lagging && !full && busy < ATTRIBUTED_PCT) {
        bisect.search(name, 'sustained');
        continue;
      }
      const byLoad = here.toSorted((a, b) => (loadOf(b) ?? 0) - (loadOf(a) ?? 0));
      // At first, a heaviest member on hold means wait: moving a lighter one
      // wouldn't relieve the pool. After a move that didn't help, the
      // next-heaviest that can move goes.
      const first = byLoad[0];
      if (!first || (!p.watch && !movable(first))) continue;
      if (isQuarantine(name)) {
        const heaviest = byLoad.find(movable);
        if (heaviest && roomForQuarantine())
          move(heaviest, freshName(QUARANTINES, 2), 'sustained', heaviest.state);
        continue;
      }
      // A lagging pool is `sustained` even when it's also full; `full` is the low-lag case (Q19).
      const reason: MoveReason = lagging ? 'sustained' : 'full';
      const plan = relief(name, byLoad.filter(movable).filter(inBudget), busy, lagging);
      if (plan) {
        plan.member.atCap = false;
        move(plan.member, plan.to, reason, 'placed');
      } else first.atCap = true;
    }
  };

  return { relieve };
}
