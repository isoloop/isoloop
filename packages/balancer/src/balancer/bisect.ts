import { isQuarantine, now, QUARANTINE, QUARANTINES, type Member } from './members';
import type { Moves } from './moves';
import type { Pools } from './pools';
import type { Settings } from './settings';
import type { ManifestLike } from './types';

/** The search for a member that blocks its pool and can't be named (Q20). */
export type Bisect = {
  search: (name: string, reason: 'spike' | 'sustained' | 'crash') => void;
  /** Whether the search still suspects it. */
  suspects: (id: string) => boolean;
  /** Whether the search moved it, and hasn't ended. */
  moved: (id: string) => boolean;
  /** The kernel gave up on it: it's out of the search. */
  forget: (id: string) => void;
  /** Ends a search whose last step is too long ago at `t`. */
  expire: (t: number) => void;
  end: () => void;
};

export function createBisect<M extends ManifestLike>(
  pools: Pools<M>,
  moves: Moves<M>,
  { steadyMs }: Settings,
): Bisect {
  const { members, membersOf, loadOf, roomForQuarantine, freshName } = pools;
  const { move, stateFor, quarantine, behind } = moves;

  /**
   * An unfinished search for the member that kills its pool (Q20).
   * `suspects` narrows with each step; `moved` is everyone it has moved so
   * far, kept in quarantine until it ends so a culprit that only shows with
   * company still meets the members it was moved with.
   */
  let bisect: { suspects: Set<string>; moved: Set<string>; at: number } | undefined;

  /**
   * A quarantine pool a bisect from `name` can have to itself (M3j): the
   * first quarantine if it holds only members this bisect moved (or none), else a
   * new quarantine pool if the cap allows. Never one that holds offenders.
   */
  const bisectPool = (name: string): string | undefined => {
    const free = membersOf(QUARANTINE).every(
      (o) => o.offences === 0 && bisect?.moved.has(o.manifest.id) === true,
    );
    if (!isQuarantine(name) && free) return QUARANTINE;
    return roomForQuarantine() ? freshName(QUARANTINES, 2) : undefined;
  };

  /**
   * Finds the member behind a pool's trouble when the kernel or `busyMs`
   * can't name it (Q20): the heavier half of the suspects moves, and
   * whichever half acts up again holds the culprit. Only into a quarantine
   * pool of its own (M3j); with none free, the pool stays as it is and its
   * members are `behind`.
   */
  const search = (name: string, reason: 'spike' | 'sustained' | 'crash'): void => {
    const here = membersOf(name).filter((m) => m.holds === 0);
    if (here.length === 0) return;
    const ids = new Set(here.map((m) => m.manifest.id));
    const prior = bisect && [...bisect.suspects].filter((id) => ids.has(id));
    const suspects = prior && prior.length > 0 ? prior : [...ids];
    if (suspects.length === 1) {
      const culprit = members.get(suspects[0] ?? '');
      bisect = undefined;
      if (!culprit) return;
      // Alone and never quarantined: a lag of its own hurts nobody else.
      if (reason !== 'crash' && membersOf(name).length === 1 && culprit.offences === 0) return;
      // Found: a worker of its own in quarantine when the cap allows (Q18),
      // so it stops taking the other suspects down with it.
      if (membersOf(name).length > 1 && roomForQuarantine()) {
        culprit.offences++;
        culprit.lastSpikeAt = culprit.quarantinedAt = now();
        move(culprit, freshName(QUARANTINES, 2), reason, stateFor(culprit));
      } else quarantine(culprit, reason, true);
      return;
    }
    const sorted = suspects
      .map((id) => members.get(id))
      .filter((m): m is Member<M> => m !== undefined)
      .toSorted((a, b) => (loadOf(b) ?? 0) - (loadOf(a) ?? 0));
    const to = bisectPool(name);
    if (to === undefined) {
      const t = now();
      for (const m of here) {
        m.stuckAt = t;
        behind(m, t);
      }
      return;
    }
    const half = sorted.slice(0, Math.ceil(sorted.length / 2));
    bisect = {
      suspects: new Set(suspects),
      moved: new Set([...(bisect?.moved ?? []), ...half.map((m) => m.manifest.id)]),
      at: now(),
    };
    for (const m of half) {
      if (!isQuarantine(name)) m.quarantinedAt = now();
      move(m, to, 'bisect', stateFor(m));
    }
  };

  return {
    search,
    suspects: (id) => bisect?.suspects.has(id) === true,
    moved: (id) => bisect?.moved.has(id) === true,
    forget(id) {
      bisect?.suspects.delete(id);
      bisect?.moved.delete(id);
    },
    expire(t) {
      if (bisect && t - bisect.at > steadyMs * 2) bisect = undefined;
    },
    end() {
      bisect = undefined;
    },
  };
}
