import type { PoolClaim } from './claim';
import { backlogNow, isQuarantine, now, QUARANTINE, type Emit, type Member } from './members';
import type { Pools } from './pools';
import type { Settings } from './settings';
import type {
  BehindEvent,
  KernelLike,
  LoadStore,
  ManifestLike,
  MoveReason,
  PlacementState,
} from './types';

/** Moves for load (not spike, crash or bisect) per member per window (M3i). */
const MOVE_BUDGET = 3;
const MOVE_BUDGET_MS = 300_000;

/** A load is written again only once it moved by this much. */
const SAVE_DELTA_PCT = 5;
/** `behind` again at most this often while it lasts. */
const BEHIND_REPEAT_MS = 30_000;

/** What moving a member needs from the balancer. */
export type MovesOptions<M extends ManifestLike> = {
  kernel: KernelLike<M>;
  claim: PoolClaim<M>;
  pools: Pools<M>;
  settings: Settings;
  loads: LoadStore | undefined;
  emit: Emit;
  disposed: () => boolean;
};

/** Moves members between pools, and in and out of the quarantine. */
export type Moves<M> = {
  inBudget: (m: Member<M>) => boolean;
  /** Writes its load to the `loads` store, if it changed enough. */
  save: (m: Member<M>) => void;
  move: (m: Member<M>, to: string, reason: MoveReason, state: PlacementState) => void;
  stateFor: (m: Member<M>) => PlacementState;
  quarantine: (m: Member<M>, reason: MoveReason, offence: boolean) => void;
  revive: (m: Member<M>) => void;
  /** Its backlog, or a bisect of its pool, has nowhere to go. */
  behind: (m: Member<M>, t: number) => void;
};

export function createMoves<M extends ManifestLike>(opts: MovesOptions<M>): Moves<M> {
  const { kernel, claim, loads, emit, disposed } = opts;
  const { members, pool, changed, loadOf } = opts.pools;
  const { maxReturns } = opts.settings;

  /** Moves in the last `MOVE_BUDGET_MS`. */
  const inBudget = (m: Member<M>): boolean => {
    const t = now();
    m.moveTimes = m.moveTimes.filter((at) => t - at < MOVE_BUDGET_MS);
    return m.moveTimes.length < MOVE_BUDGET;
  };

  const save = (m: Member<M>): void => {
    const load = loadOf(m);
    if (!loads || load === undefined) return;
    if (m.savedLoad !== undefined && Math.abs(load - m.savedLoad) < SAVE_DELTA_PCT) return;
    loads.set(m.manifest.id, load);
    m.savedLoad = load;
  };

  const move = (m: Member<M>, to: string, reason: MoveReason, state: PlacementState): void => {
    const from = m.pool;
    const id = m.manifest.id;
    const startedAt = now();
    m.knownLoad = loadOf(m) ?? m.knownLoad;
    m.state = 'moving';
    m.beats = [];
    m.lastBeatAt = undefined;
    // A never-measured isolate's way out of the quarantine is no decision
    // to help: it doesn't count toward the budget (M3j).
    if (!m.unmeasured) m.moveTimes.push(startedAt);
    m.unmeasured = false;
    m.backlogs = [];
    m.backlogHistory = [];
    // A respawned isolate counts its busy time from 0 again.
    m.busyReports = [];
    m.behind = false;
    delete m.arrival;
    // Its new pool is taken at once, so a second move in the same decision
    // doesn't pick the same fresh name.
    m.pool = to;
    changed(from);
    pool(from).watch = true;
    let stopped: Promise<void>;
    try {
      stopped = kernel.stop(id);
    } catch (error) {
      // The host's kernel throws at once for an id it no longer has.
      stopped = Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
    const settled = stopped.then(
      () => {
        // Stopped by the app in the meantime (`stop`), or disposed: no respawn.
        if (disposed() || members.get(id) !== m) return;
        changed(to);
        claim.spawn({ ...m.manifest, pool: to });
        m.state = state;
        m.arrivedAt = now();
        m.arrival = { from, to, reason, at: startedAt };
        delete m.stopping;
        emit('move', { id, from, to, reason });
      },
      () => {
        // The kernel couldn't stop it (destroyed, most likely): forget it.
        if (members.get(id) === m) members.delete(id);
      },
    );
    m.stopping = settled;
  };

  /**
   * What a member in quarantine is reported as: an offender is `quarantined`
   * (or `kept-apart` past `maxReturns`); one that never offended is only there
   * to be measured (never measured, or moved in by a bisect): `measuring`.
   */
  const stateFor = (m: Member<M>): PlacementState =>
    m.offences > maxReturns ? 'kept-apart' : m.offences > 0 ? 'quarantined' : 'measuring';

  /** Sends `m` to quarantine for misbehaving (`offence`) or to bisect. */
  const quarantine = (m: Member<M>, reason: MoveReason, offence: boolean): void => {
    m.lastSpikeAt = now();
    if (offence) {
      m.offences++;
      m.unmeasured = false;
    }
    const state = stateFor(m);
    m.quarantinedAt = now();
    if (isQuarantine(m.pool)) {
      m.state = state;
      return;
    }
    move(m, QUARANTINE, reason, state);
  };

  /**
   * A member the kernel gave up on beats again: the app restarted it
   * (`kernel.restart`). It's placed again as new (M3j): no offences, no
   * history, and its pool's rules from here.
   */
  const revive = (m: Member<M>): void => {
    m.offences = 0;
    m.state = isQuarantine(m.pool) ? stateFor(m) : 'placed';
    m.quarantinedAt = isQuarantine(m.pool) ? now() : -Infinity;
    m.lastSpikeAt = m.spikeNotedAt = m.decayAt = m.risingAt = m.stuckAt = -Infinity;
    m.arrivedAt = now();
    m.moveTimes = [];
    m.unmeasured = false;
    m.beats = [];
    m.lastBeatAt = undefined;
    m.backlogs = [];
    m.backlogHistory = [];
    m.busyReports = [];
    changed(m.pool);
  };

  const behind = (m: Member<M>, t: number): void => {
    m.behind = true;
    if (t - m.behindAt < BEHIND_REPEAT_MS) return;
    m.behindAt = t;
    const e: BehindEvent = { id: m.manifest.id, pool: m.pool, backlog: backlogNow(m, t) ?? 0 };
    emit('behind', e);
  };

  return { inBudget, save, move, stateFor, quarantine, revive, behind };
}
