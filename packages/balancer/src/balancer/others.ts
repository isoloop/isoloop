import { average, isOurs, now, trim, type Beat, type Emit } from './members';
import type { Pools } from './pools';
import type { Settings } from './settings';
import type { BeatLike, KernelLike, ManifestLike, Placement } from './types';

/** Isolates the balancer didn't place: the app spawned them with `kernel.spawn`. */
export type Others = {
  /** A beat of one, for `measure`. */
  beat: (e: BeatLike) => void;
  /** Its average load, if it has beats for a window. */
  measure: (id: string) => number | undefined;
  /** Emits `foreign` for each one newly found in a balancer pool. */
  checkForeign: () => void;
  /** Drops the beats of the ones that stopped, as of `t`. */
  forget: (t: number) => void;
  /** The ones in a balancer pool, for `placements`. */
  placements: () => Placement[];
};

export function createOthers<M extends ManifestLike>(
  kernel: KernelLike<M>,
  { members }: Pools<M>,
  { windowMs }: Settings,
  emit: Emit,
): Others {
  /** Beats of isolates the balancer didn't place, for `measure` (previews included). */
  const seen = new Map<string, { lastBeatAt: number; beats: Beat[] }>();
  /** Isolates in our pools we didn't place, by id: their pool. */
  const foreign = new Map<string, string>();

  /** A beat of an isolate the balancer doesn't place, for `measure`. */
  const beat = (e: BeatLike): void => {
    const w = seen.get(e.id);
    if (!w) {
      seen.set(e.id, { lastBeatAt: e.at, beats: [] });
      return;
    }
    w.beats.push({ at: e.at, busy: e.busyMs ?? 0, dur: e.at - w.lastBeatAt });
    w.lastBeatAt = e.at;
    trim(w.beats, windowMs, e.at);
  };

  /** Defensive: the host reserves our pools, so nobody else should be in them. */
  const checkForeign = (): void => {
    const present = new Map<string, string>();
    for (const p of kernel.pools()) {
      if (!isOurs(p.name)) continue;
      for (const id of p.members) if (!members.has(id)) present.set(id, p.name);
    }
    for (const [id, name] of present) {
      if (foreign.get(id) === name) continue;
      foreign.set(id, name);
      emit('foreign', { id, pool: name });
    }
    for (const id of foreign.keys()) if (!present.has(id)) foreign.delete(id);
  };

  return {
    beat,
    measure(id) {
      const s = seen.get(id);
      return s && average(s.beats, windowMs, now());
    },
    checkForeign,
    forget(t) {
      // Beats of isolates that stopped (a closed preview) are forgotten.
      for (const [id, w] of seen) if (t - w.lastBeatAt > windowMs * 2) seen.delete(id);
    },
    placements: () =>
      [...foreign].map(([id, name]): Placement => ({
        id,
        pool: name,
        state: 'placed',
        loadPct: average(seen.get(id)?.beats ?? [], windowMs, now()),
        foreign: true,
      })),
  };
}
