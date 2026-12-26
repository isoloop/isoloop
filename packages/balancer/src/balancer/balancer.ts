import { createBacklog } from './backlog';
import { createBisect } from './bisect';
import { claimPools } from './claim';
import {
  average,
  isQuarantine,
  now,
  QUARANTINE,
  type Member,
  live,
  backlogNow,
  type Emit,
} from './members';
import { createMoves } from './moves';
import { createOthers } from './others';
import { createPacking } from './packing';
import { createPools } from './pools';
import { createRelease } from './release';
import { createRelief } from './relief';
import { createSpikes } from './spikes';
import { BACKLOG_WINDOW_MS, PACK_STEADY_MS, STALE_MS, settingsOf } from './settings';
import type { Kernel } from '@isoloop/host';
import type {
  Balancer,
  BalancerEvents,
  BalancerOf,
  BalancerOptions,
  CrashLike,
  FailedLike,
  KernelLike,
  ManifestLike,
  Placement,
} from './types';

/** How often it decides. */
const DECIDE_MS = 500;
/** How often a changed load is written to the `loads` store. */
const SAVE_MS = 10_000;

/** A report's figure: a finite number, 0 or more. */
const valid = (x: unknown): boolean => typeof x === 'number' && Number.isFinite(x) && x >= 0;

/** Worker crash reasons whose culprit the kernel can't name: every member of the pool crashes. */
const POOL_KILL = new Set(['unresponsive', 'worker_error']);

/**
 * Automatic placement for isolates spawned through it: it places each in a
 * pool with room by measured load, moves one out when its pool lags or is
 * full, and keeps one that blocks or crashes in a quarantine pool until it's
 * quiet again.
 *
 * It decides on the main thread, from every heartbeat (`isolate:beat`), and
 * moves an isolate by stopping it and spawning it again with another `pool`;
 * the kernel never pools on its own. Isolates spawned with `kernel.spawn` are
 * never touched, and don't count toward `maxWorkers`. One balancer per kernel
 * at a time: `dispose()` frees the kernel for another.
 *
 * @param kernel The kernel to place isolates in.
 * @param opts The worker allowance and thresholds. Default: all defaults.
 * @returns The balancer.
 * @throws {KernelError} `balancer_exists` when the kernel already has a
 *   balancer that hasn't been disposed.
 * @example
 * ```ts
 * import { createBalancer } from '@isoloop/balancer';
 *
 * const balancer = createBalancer(kernel, { maxWorkers: 4 });
 * balancer.spawn({ id: 'task-1', src: '/isolates/task.js' });
 * balancer.on('move', (e) => console.log(e.id, e.from, '→', e.to, e.reason));
 * ```
 * @experimental The policy and its options may change before 1.0.
 */
export function createBalancer(kernel: Kernel, opts: BalancerOptions = {}): Balancer {
  return balance(kernel, opts);
}

/**
 * `createBalancer` for any `KernelLike`: the tests' simulated kernel.
 * @internal
 */
export function balance<M extends ManifestLike>(
  kernel: KernelLike<M>,
  opts: BalancerOptions = {},
): BalancerOf<M> {
  // One balancer per kernel at a time; throws `balancer_exists` for a second
  // until the first is disposed.
  const claim = claimPools(kernel, 'balancer');
  const settings = settingsOf(opts);
  const { windowMs } = settings;
  const loads = opts.loads;
  const packing = opts.pack?.enabled ?? true;

  const pools = createPools(kernel, settings);
  const { members, changed, reportedOf, loadOf, target } = pools;
  const listeners: { [E in keyof BalancerEvents]: Set<(e: BalancerEvents[E]) => void> } = {
    move: new Set(),
    arrived: new Set(),
    spike: new Set(),
    behind: new Set(),
    failed: new Set(),
    foreign: new Set(),
  };
  /** Pools the kernel killed since the last decision (an unnamed culprit). */
  const killed = new Set<string>();
  let lastSave = -Infinity;
  let disposed = false;

  const emit: Emit = <E extends keyof BalancerEvents>(event: E, e: BalancerEvents[E]): void => {
    for (const fn of listeners[event] as Set<(e: BalancerEvents[E]) => void>) fn(e);
  };

  const moves = createMoves({
    kernel,
    claim,
    pools,
    settings,
    loads,
    emit,
    disposed: () => disposed,
  });
  const { save, quarantine } = moves;
  const bisect = createBisect(pools, moves, settings);
  const others = createOthers(kernel, pools, settings, emit);
  const { relieve } = createRelief(pools, moves, bisect, settings);
  const { backlogs } = createBacklog(pools, moves, bisect, settings);
  const { decay, release } = createRelease(pools, moves, bisect, settings);
  const { pack } = createPacking(pools, moves);
  const spikes = createSpikes({
    pools,
    moves,
    bisect,
    others,
    settings,
    emit,
    disposed: () => disposed,
  });

  // ---- deciding ----

  const decide = (): void => {
    const t = now();
    others.checkForeign();
    others.forget(t);
    for (const name of killed) bisect.search(name, 'crash');
    killed.clear();
    bisect.expire(t);
    relieve(t);
    backlogs(t);
    decay(t);
    release(t);

    if (packing) pack(t);

    if (t - lastSave >= SAVE_MS) {
      lastSave = t;
      for (const m of members.values()) save(m);
    }
  };

  const onCrash = (e: CrashLike): void => {
    const m = members.get(e.id);
    if (!m || !live(m)) return;
    if (POOL_KILL.has(e.reason) && e.pool !== undefined) killed.add(e.pool);
    else if (e.reason === 'error') {
      // Its own fatal error: the culprit is known (Q6′).
      if (m.holds > 0) m.lastSpikeAt = now();
      else quarantine(m, 'crash', true);
    }
  };

  /**
   * The kernel gave up on a member (M3j): it leaves its pool's load, the
   * quarantine's count and any bisect, and stays where it is until the app
   * restarts it. A member mid-move was stopped by the balancer itself; its
   * respawn is a fresh start.
   */
  const onFailed = (e: FailedLike): void => {
    const m = members.get(e.id);
    if (!m || !live(m)) return;
    m.state = 'failed';
    m.beats = [];
    m.lastBeatAt = undefined;
    m.atCap = false;
    m.behind = false;
    m.busyReports = [];
    delete m.arrival;
    bisect.forget(e.id);
    changed(m.pool);
    emit('failed', { id: e.id, pool: m.pool, reason: e.reason });
  };

  const timer = setInterval(decide, DECIDE_MS);
  const offs = [
    kernel.on('isolate:crash', onCrash),
    kernel.on('isolate:beat', spikes.onBeat),
    kernel.on('isolate:failed', onFailed),
  ];

  const placement = (m: Member<M>): Placement => {
    const p: Placement = {
      id: m.manifest.id,
      pool: m.pool,
      state: m.state,
      loadPct: m.state === 'failed' ? undefined : loadOf(m),
    };
    const reported = m.state === 'failed' ? undefined : reportedOf(m, now());
    if (reported !== undefined) p.reportedPct = reported;
    if (m.atCap) p.atCap = true;
    const backlog = backlogNow(m, now());
    if (backlog !== undefined) p.backlog = backlog;
    if (m.behind) p.behind = true;
    return p;
  };

  return {
    spawn(manifest) {
      if (disposed) throw new TypeError('balancer.spawn: this balancer was disposed');
      if (manifest.pool !== undefined)
        throw new TypeError(`balancer.spawn: "${manifest.id}" names a pool; the balancer picks it`);
      if (members.has(manifest.id))
        throw new TypeError(`balancer.spawn: "${manifest.id}" is already running`);
      const known = loads?.get(manifest.id);
      // Never measured (Q17): it starts in quarantine and earns its way out.
      const to = known === undefined ? { pool: QUARANTINE, atCap: false } : target(known);
      const dest = to ?? { pool: QUARANTINE, atCap: true };
      const m: Member<M> = {
        manifest,
        pool: dest.pool,
        state: isQuarantine(dest.pool) ? 'measuring' : 'placed',
        beats: [],
        lastBeatAt: undefined,
        knownLoad: known,
        savedLoad: known,
        offences: 0,
        quarantinedAt: isQuarantine(dest.pool) ? now() : -Infinity,
        decayAt: -Infinity,
        lastSpikeAt: -Infinity,
        spikeNotedAt: -Infinity,
        holds: 0,
        atCap: dest.atCap,
        arrivedAt: now(),
        moveTimes: [],
        unmeasured: known === undefined,
        backlogs: [],
        backlog: undefined,
        backlogHistory: [],
        busyReports: [],
        risingAt: -Infinity,
        stuckAt: -Infinity,
        behind: false,
        behindAt: -Infinity,
      };
      members.set(manifest.id, m);
      changed(dest.pool);
      claim.spawn({ ...manifest, pool: dest.pool });
      return placement(m);
    },
    async stop(id) {
      const m = members.get(id);
      if (!m) return kernel.stop(id);
      save(m);
      members.delete(id);
      changed(m.pool);
      // Mid-move the kernel has already stopped the old copy, and the
      // respawn is cancelled by the member being gone: wait for the stop.
      if (m.state === 'moving' && m.stopping) return m.stopping;
      await kernel.stop(id);
    },
    placements() {
      const ours = [...members.values()].map(placement);
      return [...ours, ...others.placements()];
    },
    hold(id) {
      const m = members.get(id);
      if (!m) return () => {};
      m.holds++;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        m.holds--;
      };
    },
    report(id, { backlog, busyMs }) {
      if (backlog === undefined && busyMs === undefined)
        throw new TypeError('balancer.report: give a backlog, a busyMs or both');
      if (backlog !== undefined && !valid(backlog))
        throw new TypeError('balancer.report: backlog must be a finite number, 0 or more');
      if (busyMs !== undefined && !valid(busyMs))
        throw new TypeError('balancer.report: busyMs must be a finite number, 0 or more');
      const m = members.get(id);
      if (!m || m.state === 'failed') return;
      const t = now();
      if (backlog !== undefined) {
        const sample = { at: t, value: backlog };
        m.backlog = sample;
        m.backlogs.push(sample);
        m.backlogHistory.push(sample);
        // Keep the latest sample at or before three windows ago, and everything
        // after: two rising windows back from any report in the last one.
        while ((m.backlogs[1]?.at ?? Infinity) <= t - 3 * BACKLOG_WINDOW_MS) m.backlogs.shift();
        while ((m.backlogHistory[1]?.at ?? Infinity) <= t - PACK_STEADY_MS)
          m.backlogHistory.shift();
      }
      if (busyMs !== undefined) {
        // A total that went down: the app started counting again.
        if ((m.busyReports.at(-1)?.total ?? 0) > busyMs) m.busyReports = [];
        m.busyReports.push({ at: t, total: busyMs });
        // Keep the latest report at or before a window and the stale time ago, and everything after.
        const cut = t - windowMs - STALE_MS;
        while ((m.busyReports[1]?.at ?? Infinity) <= cut) m.busyReports.shift();
      }
    },
    measure(id) {
      const m = members.get(id);
      if (m) return average(m.beats, windowMs, now());
      return others.measure(id);
    },
    on(event, fn) {
      const set = listeners[event] as Set<typeof fn>;
      set.add(fn);
      return () => void set.delete(fn);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      claim.release();
      clearInterval(timer);
      spikes.stop();
      for (const off of offs) off();
      for (const set of Object.values(listeners)) set.clear();
    },
  };
}
