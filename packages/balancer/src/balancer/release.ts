import type { Bisect } from './bisect';
import { average, movable, type Member } from './members';
import type { Moves } from './moves';
import type { Pools } from './pools';
import type { Settings } from './settings';
import type { ManifestLike } from './types';

/** An offender's quiet window doubles with each offence up to this, or `steadyMs` if longer (M3j). */
const QUIET_CAP_MS = 120_000;

/** Lets members out of the quarantine, and their offences go. */
export type Release = {
  /** Offences that a completed quiet window clears, at `t`. */
  decay: (t: number) => void;
  /** The members that may leave the quarantine at `t`. */
  release: (t: number) => void;
};

export function createRelease<M extends ManifestLike>(
  { members, target }: Pools<M>,
  { inBudget, move }: Moves<M>,
  bisect: Bisect,
  { windowMs, steadyMs }: Settings,
): Release {
  /** The quiet window: doubled per offence, capped at 2 minutes (or `steadyMs`, if longer; M3j). */
  const steadyFor = (m: Member<M>): number =>
    Math.min(Math.max(steadyMs, QUIET_CAP_MS), steadyMs * 2 ** Math.max(0, m.offences - 1));

  /**
   * Offences decay (M3j): an offender back in a balancer pool loses one for
   * each quiet window it completes there, so one that stays quiet is back to
   * the shortest window. One that offends again soon after leaving still
   * gets a longer one, and `kept-apart` stays apart.
   */
  const decay = (t: number): void => {
    for (const m of members.values()) {
      if (m.state !== 'placed' || m.offences === 0) continue;
      if (t - Math.max(m.decayAt, m.lastSpikeAt, m.spikeNotedAt) < steadyFor(m)) continue;
      m.offences--;
      m.decayAt = t;
    }
  };

  /**
   * Out of quarantine (Q18, Q19): an isolate only there to be measured
   * (never measured, or moved there by a bisect that has ended) leaves as
   * soon as it has a measurement taken there. An offender leaves after its
   * quiet window (no spike, no crash), whatever its load. Either goes where the placement
   * rule finds room; with none, it stays, flagged at the cap.
   */
  const release = (t: number): void => {
    for (const m of members.values()) {
      if (
        (m.state !== 'quarantined' && m.state !== 'measuring') ||
        !movable(m) ||
        !(m.unmeasured || inBudget(m))
      )
        continue;
      const fresh = average(m.beats, windowMs, t);
      if (m.offences === 0) {
        // Members a bisect moved stay until it ends (culprit found, or
        // expired): "whichever half acts up again" needs them kept together.
        if (fresh === undefined || bisect.moved(m.manifest.id)) continue;
      } else if (t - Math.max(m.quarantinedAt, m.lastSpikeAt) < steadyFor(m)) continue;
      const load = fresh ?? m.knownLoad;
      if (load === undefined) continue;
      const to = target(load, m.pool);
      if (!to || to.atCap) {
        m.atCap = true;
        continue;
      }
      m.atCap = false;
      m.decayAt = t;
      move(m, to.pool, m.offences === 0 ? 'measured' : 'steady', 'placed');
    }
  };

  return { decay, release };
}
