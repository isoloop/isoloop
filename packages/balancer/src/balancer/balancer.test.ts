import { describe, expect, it } from 'vitest';
import { balance } from './balancer';
import { balancer, moves, sim, spikeTwice, start, useSim, wait, where } from '../../test/setup';
import { memoryLoads, SimKernel } from '../../test/sim';
import type { FailedEvent } from './types';

useSim();

describe('placement', () => {
  it('keeps light, measured isolates together and never moves them', async () => {
    start({ loads: memoryLoads({ a: 5, b: 5, c: 5 }) });
    for (const id of ['a', 'b', 'c']) {
      sim.load(id, 5);
      balancer.spawn({ id });
    }
    expect(balancer.placements().map((p) => p.pool)).toEqual([
      'balancer-1',
      'balancer-1',
      'balancer-1',
    ]);
    await wait(60_000);
    expect(moves).toEqual([]);
    expect(balancer.placements().every((p) => p.state === 'placed')).toBe(true);
  });

  it('gives a measured heavy isolate a pool of its own', async () => {
    start({ loads: memoryLoads({ a: 5, h: 70 }) });
    balancer.spawn({ id: 'a' });
    balancer.spawn({ id: 'h' });
    expect(where('a')?.pool).toBe('balancer-1');
    expect(where('h')?.pool).toBe('balancer-2');
  });

  it('starts a never-measured isolate in quarantine, and places it as soon as it is measured', async () => {
    const loads = memoryLoads({ a: 5 });
    start({ loads });
    sim.load('a', 5);
    sim.load('n', 10);
    balancer.spawn({ id: 'a' });
    expect(balancer.spawn({ id: 'n' })).toMatchObject({
      pool: 'balancer-quarantine-1',
      state: 'measuring',
    });
    // Under 3 s of beats: no measurement yet.
    await wait(2_000);
    expect(where('n')?.state).toBe('measuring');
    // Measured: it leaves at the next decision, with no 30 s steady window (Q5).
    await wait(2_500);
    expect(moves).toEqual([
      { id: 'n', from: 'balancer-quarantine-1', to: 'balancer-1', reason: 'measured' },
    ]);
    expect(where('n')).toMatchObject({ pool: 'balancer-1', state: 'placed' });
    await wait(20_000);
    expect(loads.all.get('n')).toBeCloseTo(10, 0);
  });

  it('turns a measuring isolate that offends into a quarantined one in place, and it leaves as steady', async () => {
    start({ loads: memoryLoads({ a: 5 }) });
    sim.load('a', 5);
    sim.load('n', 10);
    balancer.spawn({ id: 'a' });
    balancer.spawn({ id: 'n' });
    expect(where('n')?.state).toBe('measuring');
    const spikes: { id: string; action: string }[] = [];
    balancer.on('spike', (e) => spikes.push(e));
    await wait(1_000);
    await spikeTwice('n');
    expect(spikes.at(-1)).toMatchObject({ id: 'n', action: 'quarantined' });
    expect(where('n')).toMatchObject({ pool: 'balancer-quarantine-1', state: 'quarantined' });
    // Quarantined in place: no move event, and it stays for its quiet window.
    expect(moves).toEqual([]);
    await wait(10_000);
    expect(where('n')?.state).toBe('quarantined');
    await wait(40_000);
    expect(moves).toEqual([
      { id: 'n', from: 'balancer-quarantine-1', to: 'balancer-1', reason: 'steady' },
    ]);
  });

  it('rejects a manifest that names a pool', () => {
    start();
    expect(() => balancer.spawn({ id: 'a', pool: 'p' })).toThrow(/names a pool/);
  });
});

describe('sustained load', () => {
  it('moves the heavy member out, keeps the light ones together, and settles', async () => {
    start({ loads: memoryLoads({ a: 5, b: 5, h: 5 }) });
    for (const id of ['a', 'b', 'h']) {
      sim.load(id, 5);
      balancer.spawn({ id });
    }
    await wait(5_000);
    sim.load('h', 70);
    await wait(5_000);
    expect(moves).toEqual([{ id: 'h', from: 'balancer-1', to: 'balancer-2', reason: 'sustained' }]);
    expect(where('a')?.pool).toBe('balancer-1');
    expect(where('b')?.pool).toBe('balancer-1');
    // No flapping: the heavy one stays apart and nothing else moves.
    await wait(120_000);
    expect(moves).toHaveLength(1);
  });

  it('respects the worker cap: no pool beyond it, the mover stays and is flagged', async () => {
    // maxWorkers 1: balancer-1 only (the quarantine is allowed on top).
    start({ maxWorkers: 1, loads: memoryLoads({ a: 5, h: 5 }) });
    sim.load('a', 5);
    sim.load('h', 5);
    balancer.spawn({ id: 'a' });
    balancer.spawn({ id: 'h' });
    // Not enough to spike, enough to stay over the sustained threshold.
    sim.load('h', 75);
    await wait(10_000);
    expect(moves).toEqual([]);
    expect(where('h')).toMatchObject({ pool: 'balancer-1', atCap: true });
    expect(sim.peakBalancerPools).toBeLessThanOrEqual(1);
  });

  it('counts only its own pools toward the cap, however many workers the page runs', () => {
    start({ maxWorkers: 2, loads: memoryLoads({ a: 50, b: 50, c: 50 }) });
    // A busy page: workers the app runs itself don't count (ADR 0017, amended).
    sim.spawn({ id: 'dashboard' });
    for (let i = 1; i <= 8; i++) sim.spawn({ id: `data-${i}`, pool: `data-${i}` });
    expect(balancer.spawn({ id: 'a' })).toMatchObject({ pool: 'balancer-1' });
    expect(balancer.spawn({ id: 'b' })).toMatchObject({ pool: 'balancer-2' });
    expect(where('b')?.atCap).toBeUndefined();
    // A third pool would pass the allowance of 2.
    expect(balancer.spawn({ id: 'c' })).toMatchObject({ atCap: true });
    expect(sim.peakBalancerPools).toBe(2);
  });

  it('allows the quarantine on top of the cap', async () => {
    start({ maxWorkers: 1, loads: memoryLoads({ a: 5, s: 5 }) });
    for (const id of ['a', 's']) {
      sim.load(id, 5);
      balancer.spawn({ id });
    }
    await wait(1_000);
    await spikeTwice('s', 400);
    expect(where('s')).toMatchObject({ pool: 'balancer-quarantine-1', state: 'quarantined' });
    expect(sim.peakBalancerPools).toBe(1);
  });
});

describe('a full pool (Q15)', () => {
  it('moves the heaviest member out of a pool at 80 % or more, even with no lag', async () => {
    // Work that yields often: the pool is full, but its lag stays low.
    start({ loads: memoryLoads({ a: 20, b: 20, h: 15 }) });
    for (const id of ['a', 'b', 'h']) {
      sim.load(id, 15);
      balancer.spawn({ id });
    }
    expect(new Set(balancer.placements().map((p) => p.pool))).toEqual(new Set(['balancer-1']));
    await wait(5_000);
    expect(moves).toEqual([]);
    sim.load('h', 55);
    sim.hidden('h', -40); // keeps the simulated lag under the sustained threshold
    await wait(5_000);
    expect(moves).toEqual([{ id: 'h', from: 'balancer-1', to: 'balancer-2', reason: 'full' }]);
    expect(where('a')?.pool).toBe('balancer-1');
    // Below 80 % now (a + b = 30 %): nothing else moves.
    await wait(60_000);
    expect(moves).toHaveLength(1);
  });

  it('reports a pool that is full and lagging as sustained', async () => {
    start({ loads: memoryLoads({ a: 20, b: 20, h: 15 }) });
    for (const id of ['a', 'b', 'h']) {
      sim.load(id, 15);
      balancer.spawn({ id });
    }
    await wait(2_000);
    sim.load('h', 55); // 85 % in all, and the simulated lag goes over 50 ms
    await wait(5_000);
    expect(moves).toEqual([{ id: 'h', from: 'balancer-1', to: 'balancer-2', reason: 'sustained' }]);
  });

  it('leaves a full pool alone between 60 % and 80 %', async () => {
    start({ loads: memoryLoads({ a: 20, b: 20 }) });
    for (const id of ['a', 'b']) {
      sim.load(id, 20);
      balancer.spawn({ id });
    }
    await wait(2_000);
    sim.load('a', 35);
    sim.load('b', 35);
    await wait(30_000);
    expect(moves).toEqual([]);
  });
});

describe('after a move', () => {
  it("moves the next-heaviest member when the source pool's lag doesn't fall", async () => {
    const ids = ['h1', 'h2', 'l1', 'l2', 'l3', 'l4', 'l5', 'l6', 'l7'];
    start({ loads: memoryLoads(Object.fromEntries(ids.map((id) => [id, 1]))) });
    for (const id of ids) balancer.spawn({ id });
    // 12 + 11 + 7 × 9.5 = 89.5 % of a beat: over the sustained threshold, under a spike.
    sim.load('h1', 12);
    sim.load('h2', 11);
    for (const id of ids.slice(2)) sim.load(id, 9.5);
    await wait(5_000);
    expect(moves).toEqual([
      { id: 'h1', from: 'balancer-1', to: 'balancer-2', reason: 'sustained' },
    ]);
    // Without h1, balancer-1 is still at 77.5 %: the next window moves h2.
    await wait(5_000);
    expect(moves).toEqual([
      { id: 'h1', from: 'balancer-1', to: 'balancer-2', reason: 'sustained' },
      { id: 'h2', from: 'balancer-1', to: 'balancer-2', reason: 'sustained' },
    ]);
    await wait(60_000);
    expect(moves).toHaveLength(2);
  });

  it('after a move that did not help, a held heaviest member no longer blocks the next one', async () => {
    const ids = ['h1', 'h2', 'h3', 'l1', 'l2', 'l3', 'l4', 'l5', 'l6'];
    start({ loads: memoryLoads(Object.fromEntries(ids.map((id) => [id, 1]))) });
    for (const id of ids) balancer.spawn({ id });
    sim.load('h1', 13);
    sim.load('h2', 12);
    sim.load('h3', 11);
    // 13 + 12 + 11 + 6 × 9.2 = 91.2 %; without h1, 78.2 %: still over.
    for (const id of ids.slice(3)) sim.load(id, 9.2);
    await wait(5_000);
    expect(moves.map((m) => m.id)).toEqual(['h1']);
    balancer.hold('h2');
    await wait(5_000);
    expect(moves.map((m) => m.id)).toEqual(['h1', 'h3']);
  });
});

describe('one balancer per kernel', () => {
  it('a second balancer on the same kernel throws balancer_exists', () => {
    start();
    expect(() => balance(sim)).toThrow(expect.objectContaining({ code: 'balancer_exists' }));
  });

  it('allows a new balancer once the first is disposed; the old one spawns nothing', async () => {
    start({}, new SimKernel());
    const first = balancer;
    first.spawn({ id: 'a' });
    first.dispose();
    first.dispose(); // twice is harmless
    expect(() => first.spawn({ id: 'b' })).toThrow(/disposed/);
    // The kernel's claim is free again.
    start({}, sim);
    expect(() => balancer.spawn({ id: 'c' })).not.toThrow();
    // And held again by the new one.
    expect(() => balance(sim)).toThrow(expect.objectContaining({ code: 'balancer_exists' }));
    await wait(100);
  });

  it("rejects a kernel that has no claim of its own and isn't the host's", () => {
    start();
    const plain = {
      spawn: () => {},
      stop: async () => {},
      isolates: () => [],
      pools: () => [],
      on: () => () => {},
    };
    expect(() => balance(plain)).toThrow(expect.objectContaining({ code: 'invalid_config' }));
  });

  it("names its pools balancer-N and its quarantines balancer-quarantine-N, which plain spawn can't use", () => {
    start({ loads: memoryLoads({ a: 5, h: 70 }) });
    balancer.spawn({ id: 'a' });
    balancer.spawn({ id: 'h' });
    balancer.spawn({ id: 'n' });
    expect(balancer.placements().map((p) => p.pool)).toEqual([
      'balancer-1',
      'balancer-2',
      'balancer-quarantine-1',
    ]);
    expect(() => sim.spawn({ id: 'x', pool: 'balancer-1' })).toThrow(
      expect.objectContaining({ code: 'reserved_pool' }),
    );
  });
});

describe('measure', () => {
  it("measures any isolate's load over the last 3 s, a preview's included", async () => {
    start({ loads: memoryLoads({ a: 5 }) });
    sim.load('a', 5);
    balancer.spawn({ id: 'a' });
    sim.spawn({ id: 'preview' });
    sim.load('preview', 35);
    expect(balancer.measure('preview')).toBeUndefined();
    await wait(1_000);
    expect(balancer.measure('preview')).toBeUndefined();
    await wait(3_000);
    expect(balancer.measure('preview')).toBeCloseTo(35, 0);
    expect(balancer.measure('a')).toBeCloseTo(5, 0);
    sim.load('preview', 10);
    await wait(3_100);
    expect(balancer.measure('preview')).toBeCloseTo(10, 0);
    expect(balancer.measure('nobody')).toBeUndefined();
  });
});

describe('foreign members (defensive)', () => {
  it('flags an isolate it did not place in one of its pools, emits foreign once, never moves it', async () => {
    start({ loads: memoryLoads({ a: 5 }) });
    const seen: unknown[] = [];
    balancer.on('foreign', (e) => seen.push(e));
    balancer.spawn({ id: 'a' });
    sim.spawnAnywhere({ id: 'intruder', pool: 'balancer-1' });
    sim.load('intruder', 90);
    await wait(10_000);
    expect(seen).toEqual([{ id: 'intruder', pool: 'balancer-1' }]);
    expect(where('intruder')).toMatchObject({ pool: 'balancer-1', foreign: true });
    expect(moves.some((m) => m.id === 'intruder')).toBe(false);
    await sim.stop('intruder');
    await wait(600);
    expect(where('intruder')).toBeUndefined();
  });
});

describe('what it leaves alone', () => {
  it('never moves isolates spawned through the kernel, nor one on hold', async () => {
    start({ loads: memoryLoads({ a: 5, h: 5 }) });
    sim.spawn({ id: 'manual-1', pool: 'creator-pool-1' });
    sim.spawn({ id: 'manual-2', pool: 'creator-pool-1' });
    sim.load('manual-1', 90);
    sim.load('a', 5);
    balancer.spawn({ id: 'a' });
    balancer.spawn({ id: 'h' });
    const release = balancer.hold('h');
    sim.load('h', 75);
    await wait(10_000);
    expect(moves).toEqual([]);
    expect(sim.poolOf('manual-1')).toBe('creator-pool-1');
    release();
    await wait(5_000);
    expect(moves).toEqual([{ id: 'h', from: 'balancer-1', to: 'balancer-2', reason: 'sustained' }]);
  });
});

/** Starts `a` and `s`, then makes `s` spike twice so it is mid-move (stops take 200 ms). */
const quarantineS = async (): Promise<void> => {
  start({ loads: memoryLoads({ a: 5, s: 5 }) });
  sim.load('a', 5);
  sim.load('s', 5);
  balancer.spawn({ id: 'a' });
  balancer.spawn({ id: 's' });
  await wait(1_000);
  sim.burst('s', 300);
  await wait(1_000);
  sim.stopDelayMs = 200;
  sim.burst('s', 300);
  await wait(300);
};

describe('stop during a move', () => {
  it('cancels the move, respawns nothing and resolves', async () => {
    await quarantineS();
    expect(where('s')?.state).toBe('moving');
    const spawnedBefore = sim.spawned.length;
    const stopped = balancer.stop('s');
    await wait(500);
    await expect(stopped).resolves.toBeUndefined();
    expect(sim.spawned.length).toBe(spawnedBefore);
    expect(where('s')).toBeUndefined();
    expect(sim.pools().flatMap((p) => p.members)).not.toContain('s');
    expect(moves.filter((m) => m.id === 's')).toEqual([]);
  });

  it('cancels it while the member is held, and the release does nothing', async () => {
    await quarantineS();
    const release = balancer.hold('a');
    expect(where('s')?.state).toBe('moving');
    const releaseS = balancer.hold('s');
    const stopped = balancer.stop('s');
    await wait(500);
    await stopped;
    releaseS();
    release();
    expect(where('s')).toBeUndefined();
    expect(sim.spawned.filter((m) => m.id === 's')).toHaveLength(1);
  });

  it('lets the same id be spawned again after the cancelled move', async () => {
    await quarantineS();
    const stopped = balancer.stop('s');
    await wait(500);
    await stopped;
    balancer.spawn({ id: 's' });
    expect(where('s')?.state).not.toBe('moving');
    expect(sim.pools().flatMap((p) => p.members)).toContain('s');
  });
});

describe('fewer moves (M3i)', () => {
  it("doesn't move when the moves it could make can't bring the pool back under", async () => {
    // balancer-1: x. balancer-2: h1 and five more. The cap allows no third pool.
    const ids = ['h1', 'a', 'b', 'c', 'd', 'e'];
    start({
      maxWorkers: 2,
      loads: memoryLoads({ x: 70, ...Object.fromEntries(ids.map((id) => [id, 1])) }),
    });
    balancer.spawn({ id: 'x' });
    for (const id of ids) balancer.spawn({ id });
    expect(where('x')?.pool).toBe('balancer-1');
    expect(new Set(ids.map((id) => where(id)?.pool))).toEqual(new Set(['balancer-2']));
    sim.load('x', 35);
    sim.load('h1', 20);
    for (const id of ids.slice(1)) sim.load(id, 13);
    // balancer-2 at 85 % and lagging. h1 fits in balancer-1 (35 + 20), but
    // that leaves 65 %, and nothing else fits: no move is worth its restart.
    await wait(20_000);
    expect(moves).toEqual([]);
    expect(where('h1')?.atCap).toBe(true);
  });

  it('moves a member for load at most 3 times in 5 minutes', async () => {
    start({ loads: memoryLoads({ a: 5, h: 5 }) });
    const at = new Map<string, number[]>();
    // Moves for load count; spike, crash and bisect moves protect the others and don't.
    const forLoad = new Set(['sustained', 'full', 'backlog', 'pack', 'steady']);
    balancer.on('move', (e) => {
      if (forLoad.has(e.reason)) at.set(e.id, [...(at.get(e.id) ?? []), performance.now()]);
    });
    sim.load('a', 5);
    sim.load('h', 5);
    balancer.spawn({ id: 'a' });
    balancer.spawn({ id: 'h' });
    // h turns heavy for 10 s, then quiet for 70 s: moved out, then packed
    // together again, every 80 s without a budget.
    /* oxlint-disable no-await-in-loop */
    for (let cycle = 0; cycle < 8; cycle++) {
      sim.load('h', 80);
      await wait(10_000);
      sim.load('h', 5);
      await wait(70_000);
    }
    /* oxlint-enable no-await-in-loop */
    expect(moves.some((m) => m.reason === 'pack')).toBe(true);
    for (const times of at.values())
      for (let i = 3; i < times.length; i++)
        expect((times[i] ?? 0) - (times[i - 3] ?? 0)).toBeGreaterThanOrEqual(300_000);
    // Fewer than one move out per cycle: the budget held h back at least once.
    expect(moves.filter((m) => m.id === 'h' && m.reason === 'sustained').length).toBeLessThan(8);
  });

  it('reports what each move cost, from stop to the first beat in the new pool', async () => {
    const slowStop = new SimKernel();
    slowStop.stopDelayMs = 200;
    start({ loads: memoryLoads({ a: 5, h: 5 }) }, slowStop);
    const arrived: { id: string; to: string; reason: string; costMs: number }[] = [];
    balancer.on('arrived', (e) => arrived.push(e));
    for (const id of ['a', 'h']) {
      sim.load(id, 5);
      balancer.spawn({ id });
    }
    await wait(5_000);
    sim.load('h', 80);
    await wait(5_000);
    expect(moves).toEqual([{ id: 'h', from: 'balancer-1', to: 'balancer-2', reason: 'sustained' }]);
    expect(arrived).toEqual([
      expect.objectContaining({
        id: 'h',
        from: 'balancer-1',
        to: 'balancer-2',
        reason: 'sustained',
      }),
    ]);
    expect(arrived[0]?.costMs).toBeGreaterThanOrEqual(200);
    expect(arrived[0]?.costMs).toBeLessThan(600);
  });
});

/** Reports a running `busyMs` total for every id once a second, growing by `pct(id)` % of each second. */
const reportingBusy = (ids: string[], pct: (id: string) => number): (() => void) => {
  const totals = new Map<string, number>();
  const iv = setInterval(() => {
    for (const id of ids) {
      const total = (totals.get(id) ?? 0) + pct(id) * 10;
      totals.set(id, total);
      balancer.report(id, { busyMs: total });
    }
  }, 1_000);
  return () => clearInterval(iv);
};

describe('reported busy time (M3j)', () => {
  it('reads work the beats miss from the report: a full pool moves its heaviest instead of bisecting', async () => {
    const ids = ['a', 'b', 'c', 'd'];
    start({ loads: memoryLoads(Object.fromEntries(ids.map((id) => [id, 1]))) });
    for (const id of ids) {
      sim.load(id, 1);
      balancer.spawn({ id });
    }
    // Work resumed after `await`: the worker pays for it, the beats don't
    // show it, and the app reports it from the start.
    const stop = reportingBusy(['a', 'b'], (id) => (id === 'a' ? 50 : 30));
    await wait(5_000);
    sim.hidden('a', 50);
    sim.hidden('b', 30);
    await wait(8_000);
    stop();
    expect(moves.length).toBeGreaterThan(0);
    expect(moves.some((m) => m.reason === 'bisect')).toBe(false);
    // 80 % reported: the full-pool trigger, which the beats alone never reach.
    expect(moves[0]).toMatchObject({ id: 'a', reason: 'full' });
  });

  it("takes the larger of the beats' and the report's figures, and drops a stale report", async () => {
    start({ loads: memoryLoads({ a: 5 }) });
    sim.load('a', 5);
    balancer.spawn({ id: 'a' });
    let stop = reportingBusy(['a'], () => 30);
    await wait(5_000);
    expect(where('a')?.reportedPct).toBeCloseTo(30, 0);
    expect(where('a')?.loadPct).toBeCloseTo(30, 0);
    stop();
    // Under the beats' 5 %: the beats' figure wins.
    stop = reportingBusy(['a'], () => 1);
    await wait(5_000);
    expect(where('a')?.loadPct).toBeCloseTo(5, 0);
    stop();
    await wait(11_000);
    expect(where('a')?.reportedPct).toBeUndefined();
    expect(where('a')?.loadPct).toBeCloseTo(5, 0);
  });

  it('starts counting again when the total goes down', async () => {
    start({ loads: memoryLoads({ a: 5 }) });
    sim.load('a', 5);
    balancer.spawn({ id: 'a' });
    balancer.report('a', { busyMs: 100_000 });
    await wait(1_000);
    let total = 0;
    const iv = setInterval(() => {
      total += 200;
      balancer.report('a', { busyMs: total });
    }, 1_000);
    await wait(5_000);
    clearInterval(iv);
    expect(where('a')?.reportedPct).toBeCloseTo(20, 0);
  });

  it('rejects a report with neither field, or a busyMs that is not a finite number of 0 or more', () => {
    start();
    balancer.spawn({ id: 'a' });
    expect(() => balancer.report('a', {})).toThrow(TypeError);
    expect(() => balancer.report('a', { busyMs: -1 })).toThrow(TypeError);
    expect(() => balancer.report('a', { busyMs: Number.POSITIVE_INFINITY })).toThrow(TypeError);
    expect(() => balancer.report('a', { busyMs: 10 })).not.toThrow();
  });
});

describe('isolates the kernel gave up on (M3j)', () => {
  it('marks a failed member, takes it out of its pool, and never moves or restarts it', async () => {
    start({ loads: memoryLoads({ a: 5, b: 5 }) });
    for (const id of ['a', 'b']) {
      sim.load(id, 5);
      balancer.spawn({ id });
    }
    await wait(5_000);
    const failed: FailedEvent[] = [];
    balancer.on('failed', (e) => failed.push(e));
    sim.fail('b');
    expect(failed).toEqual([{ id: 'b', pool: 'balancer-1', reason: 'unresponsive' }]);
    expect(where('b')).toMatchObject({ state: 'failed', loadPct: undefined });
    // `a` alone now: its pool's load no longer counts `b`.
    sim.load('a', 50);
    await wait(10_000);
    expect(moves).toEqual([]);
    expect(() => balancer.report('b', { backlog: 3 })).not.toThrow();
    expect(where('b')?.backlog).toBeUndefined();
    await wait(300_000);
    expect(moves.filter((m) => m.id === 'b')).toEqual([]);
    expect(sim.spawned.filter((m) => m.id === 'b')).toHaveLength(1);
    expect(where('b')?.state).toBe('failed');
  });

  it('places it again as new once the app restarts it', async () => {
    start({ loads: memoryLoads({ a: 5, b: 5 }) });
    for (const id of ['a', 'b']) {
      sim.load(id, 5);
      balancer.spawn({ id });
    }
    await wait(1_000);
    sim.fail('b');
    await wait(5_000);
    sim.restart('b');
    await wait(5_000);
    expect(where('b')).toMatchObject({ pool: 'balancer-1', state: 'placed' });
    expect(where('b')?.loadPct).toBeCloseTo(5, 0);
  });

  it('never revives a member that a blocking neighbour got given up on', async () => {
    const ids = ['a', 'b', 'c', 'd'];
    start(
      { loads: memoryLoads(Object.fromEntries(ids.map((id) => [id, 5]))) },
      new SimKernel({ maxRestarts: 3 }),
    );
    for (const id of ids) {
      sim.load(id, 5);
      balancer.spawn({ id });
    }
    const failedAt = new Map<string, number>();
    balancer.on('failed', (e) =>
      failedAt.set(e.id, sim.spawned.filter((m) => m.id === e.id).length),
    );
    await wait(1_000);
    sim.block('c');
    await wait(60_000);
    expect(failedAt.has('c')).toBe(true);
    await wait(300_000);
    for (const [id, spawns] of failedAt) {
      expect(where(id)?.state).toBe('failed');
      expect(sim.spawned.filter((m) => m.id === id)).toHaveLength(spawns);
    }
    for (const id of ids.filter((x) => !failedAt.has(x))) expect(where(id)?.state).toBe('placed');
  });
});

describe('the move budget after a first measurement (M3j)', () => {
  it("doesn't count a never-measured isolate's way out of the quarantine", async () => {
    // The File processor: every processor starts unmeasured, so each one's
    // first move is out of the quarantine, about 3 s in. It isn't a decision
    // to help, so it doesn't use up one of the 3 moves in 5 minutes.
    start({ loads: memoryLoads({ a: 50 }) });
    sim.load('a', 50);
    sim.load('h', 15);
    balancer.spawn({ id: 'a' });
    balancer.spawn({ id: 'h' });
    await wait(5_000);
    // Measured at 15 %: no room with a's 50 %, so a pool of its own.
    expect(moves).toEqual([
      { id: 'h', from: 'balancer-quarantine-1', to: 'balancer-2', reason: 'measured' },
    ]);
    sim.load('a', 20);
    // Held, a stays put: h is the one that packs.
    balancer.hold('a');
    // Quiet for a minute, alone: h packs in with a (35 %), its first counted move.
    await wait(70_000);
    expect(moves.at(-1)).toMatchObject({ id: 'h', to: 'balancer-1', reason: 'pack' });
    // Its second: two spikes send it to the quarantine.
    await spikeTwice('h');
    expect(moves.at(-1)).toMatchObject({ id: 'h', to: 'balancer-quarantine-1', reason: 'spike' });
    // Its third: out after its 30 s quiet window, well within 5 minutes of the first.
    await wait(32_000);
    expect(moves.at(-1)).toMatchObject({
      id: 'h',
      from: 'balancer-quarantine-1',
      reason: 'steady',
    });
    expect(where('h')?.state).toBe('placed');
  });
});
