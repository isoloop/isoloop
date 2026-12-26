import { describe, expect, it } from 'vitest';
import { balancer, moves, reporting, sim, start, useSim, wait, where } from '../../test/setup';
import { memoryLoads } from '../../test/sim';

useSim();

describe('backlog (M3i)', () => {
  it('moves members of a pool that keeps up on CPU but falls behind, one at a time', async () => {
    // Firefox in the File processor: one pool under the full line and with
    // low lag, but its queues growing.
    const ids = ['p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7', 'p8'];
    start({ maxWorkers: 2, loads: memoryLoads(Object.fromEntries(ids.map((id) => [id, 1]))) });
    for (const id of ids) {
      sim.load(id, 9);
      balancer.spawn({ id });
    }
    const behind: unknown[] = [];
    balancer.on('behind', (e) => behind.push(e));
    await wait(5_000);
    expect(moves).toEqual([]);
    const t0 = performance.now();
    // Each group of two shares one growing backlog.
    const stop = reporting(
      ids,
      (id) => Math.round((performance.now() - t0) / 100) + ids.indexOf(id),
    );
    await wait(120_000);
    stop();
    expect(moves.length).toBeGreaterThanOrEqual(3);
    expect(moves.every((m) => m.reason === 'backlog')).toBe(true);
    expect(moves[0]).toMatchObject({ from: 'balancer-1', to: 'balancer-2' });
    // Within the cap, split until neither pool has room with less load.
    const counts = ['balancer-1', 'balancer-2'].map(
      (n) => balancer.placements().filter((p) => p.pool === n).length,
    );
    expect(counts).toEqual([4, 4]);
    expect(sim.peakBalancerPools).toBe(2);
    expect(behind.length).toBeGreaterThan(0);
  });

  it('waits a fresh 10 s window between backlog moves', async () => {
    const ids = ['p1', 'p2', 'p3', 'p4'];
    start({ maxWorkers: 4, loads: memoryLoads(Object.fromEntries(ids.map((id) => [id, 1]))) });
    const at: number[] = [];
    balancer.on('move', () => at.push(performance.now()));
    for (const id of ids) {
      sim.load(id, 10);
      balancer.spawn({ id });
    }
    const t0 = performance.now();
    const stop = reporting(ids, () => Math.round((performance.now() - t0) / 100));
    await wait(60_000);
    stop();
    expect(at.length).toBeGreaterThanOrEqual(2);
    for (let i = 1; i < at.length; i++)
      expect((at[i] ?? 0) - (at[i - 1] ?? 0)).toBeGreaterThanOrEqual(10_000);
  });

  it('leaves a steady backlog alone, and treats a report older than 10 s as none', async () => {
    start({ loads: memoryLoads({ a: 5, b: 5 }) });
    for (const id of ['a', 'b']) {
      sim.load(id, 5);
      balancer.spawn({ id });
    }
    // Not zero, but not growing: it keeps up.
    let stop = reporting(['a'], () => 50);
    await wait(30_000);
    stop();
    expect(moves).toEqual([]);
    // Growing, but only for 8 s, then silent.
    const t0 = performance.now();
    stop = reporting(['b'], () => Math.round((performance.now() - t0) / 100));
    await wait(8_000);
    stop();
    await wait(30_000);
    expect(moves).toEqual([]);
    expect(where('b')?.backlog).toBeUndefined();
  });

  it('reports behind when the isolate has its pool to itself, at most every 30 s', async () => {
    start({ loads: memoryLoads({ a: 5, h: 70 }) });
    sim.load('a', 5);
    sim.load('h', 70);
    balancer.spawn({ id: 'a' });
    balancer.spawn({ id: 'h' });
    const behind: { at: number; id: string }[] = [];
    balancer.on('behind', (e) => behind.push({ at: performance.now(), id: e.id }));
    const t0 = performance.now();
    const stop = reporting(['h'], () => Math.round((performance.now() - t0) / 100));
    // Two rising windows (M3j): 20 s of reports.
    await wait(22_000);
    expect(behind.map((b) => b.id)).toEqual(['h']);
    expect(where('h')).toMatchObject({ pool: 'balancer-2', behind: true });
    await wait(60_000);
    expect(behind.length).toBeGreaterThanOrEqual(2);
    expect(behind.length).toBeLessThanOrEqual(4);
    for (let i = 1; i < behind.length; i++)
      expect((behind[i]?.at ?? 0) - (behind[i - 1]?.at ?? 0)).toBeGreaterThanOrEqual(30_000);
    stop();
    expect(moves).toEqual([]);
    await wait(15_000);
    expect(where('h')?.behind).toBeUndefined();
  });

  it('rejects a backlog that is not a finite number of 0 or more, and ignores ids it did not place', () => {
    start();
    balancer.spawn({ id: 'a' });
    expect(() => balancer.report('a', { backlog: -1 })).toThrow(TypeError);
    expect(() => balancer.report('a', { backlog: Number.NaN })).toThrow(TypeError);
    expect(() => balancer.report('nobody', { backlog: 3 })).not.toThrow();
    balancer.report('a', { backlog: 3 });
    expect(where('a')?.backlog).toBe(3);
  });
});

describe('a backlog move needs two rising windows (M3j)', () => {
  it("doesn't move on a backlog that rose over one 10 s window and then held", async () => {
    // A queue at a steady rate jumps now and then: one rise isn't falling behind.
    const ids = ['p1', 'p2', 'p3', 'p4'];
    start({ maxWorkers: 4, loads: memoryLoads(Object.fromEntries(ids.map((id) => [id, 1]))) });
    for (const id of ids) {
      sim.load(id, 10);
      balancer.spawn({ id });
    }
    const t0 = performance.now();
    const stop = reporting(ids, () => (performance.now() - t0 < 15_000 ? 0 : 10));
    await wait(60_000);
    stop();
    expect(moves).toEqual([]);
  });

  it('moves once the backlog has risen over two windows in a row', async () => {
    const ids = ['p1', 'p2', 'p3', 'p4'];
    start({ maxWorkers: 4, loads: memoryLoads(Object.fromEntries(ids.map((id) => [id, 1]))) });
    for (const id of ids) {
      sim.load(id, 10);
      balancer.spawn({ id });
    }
    const t0 = performance.now();
    const at: number[] = [];
    balancer.on('move', () => at.push(performance.now() - t0));
    const stop = reporting(ids, () => Math.round((performance.now() - t0) / 1_000));
    await wait(30_000);
    stop();
    expect(at.length).toBeGreaterThanOrEqual(1);
    // Not before 20 s of reports.
    expect(at[0]).toBeGreaterThanOrEqual(20_000);
    expect(at[0]).toBeLessThan(25_000);
  });
});

/**
 * The File processor's fault runs on 0.1.0-next.3: two image processors
 * crash on a corrupt file and are bisected into two quarantine pools; the
 * second counts toward the cap, so the six others, sharing one worker and
 * falling behind, have nowhere to go.
 */
const twoQuarantines = async (): Promise<string[]> => {
  const ids = ['p1', 'p2', 'p3', 'p4', 'p5', 'p6'];
  start({
    maxWorkers: 2,
    loads: memoryLoads({ ...Object.fromEntries(ids.map((id) => [id, 9])), o1: 25, o2: 25 }),
  });
  for (const id of ids) {
    sim.load(id, 9);
    balancer.spawn({ id });
  }
  for (const id of ['o1', 'o2']) {
    sim.load(id, 25);
    balancer.spawn({ id });
  }
  await wait(2_000);
  for (const id of ['o1', 'o2'])
    sim.crash({ id, reason: 'error', pool: where(id)?.pool ?? 'balancer-2' });
  await wait(2_000);
  sim.block('o1');
  await wait(1_500);
  sim.unblock('o1');
  await wait(2_000);
  const quarantines = new Set(['o1', 'o2'].map((id) => where(id)?.pool));
  expect(quarantines).toEqual(new Set(['balancer-quarantine-1', 'balancer-quarantine-2']));
  expect(new Set(ids.map((id) => where(id)?.pool))).toEqual(new Set(['balancer-1']));
  return ids;
};

describe('a backlog outranks a second quarantine worker (M3j)', () => {
  it('folds the second quarantine into the first so the backlog can move', async () => {
    const ids = await twoQuarantines();
    const t0 = performance.now();
    const stop = reporting(ids, () => Math.round((performance.now() - t0) / 100));
    await wait(30_000);
    stop();
    const room = moves.filter((m) => m.reason === 'room');
    expect(room).toEqual([
      expect.objectContaining({ from: 'balancer-quarantine-2', to: 'balancer-quarantine-1' }),
    ]);
    const backlog = moves.filter((m) => m.reason === 'backlog');
    expect(backlog.length).toBeGreaterThanOrEqual(1);
    expect(backlog[0]).toMatchObject({ from: 'balancer-1', to: 'balancer-2' });
    expect(sim.peakBalancerPools).toBeLessThanOrEqual(2);
  });

  it('gives a worker that frees up to the backlog, not to a new quarantine', async () => {
    const ids = ['p1', 'p2', 'p3', 'p4', 'p5', 'p6'];
    start({
      maxWorkers: 2,
      loads: memoryLoads({ ...Object.fromEntries(ids.map((id) => [id, 9])), x: 50, o1: 5, o2: 5 }),
    });
    for (const id of [...ids, 'x', 'o1', 'o2']) {
      sim.load(id, id === 'x' ? 50 : id.startsWith('o') ? 5 : 9);
      balancer.spawn({ id });
    }
    await wait(2_000);
    expect(where('x')?.pool).toBe('balancer-2');
    for (const id of ['o1', 'o2'])
      sim.crash({ id, reason: 'error', pool: where(id)?.pool ?? 'balancer-1' });
    await wait(2_000);
    expect(where('o1')?.pool).toBe('balancer-quarantine-1');
    const t0 = performance.now();
    const stop = reporting(ids, () => Math.round((performance.now() - t0) / 100));
    // Rising over two windows, with nowhere to go: the six are behind.
    await wait(22_000);
    expect(where('p1')?.behind).toBe(true);
    // The app stops x, freeing balancer-2, and before the next decision the
    // quarantine's worker dies: its search runs first.
    const stopped = balancer.stop('x');
    await stopped;
    for (const id of ['o1', 'o2'])
      sim.crash({ id, reason: 'unresponsive', pool: 'balancer-quarantine-1' });
    await wait(3_000);
    stop();
    expect(moves.filter((m) => m.to === 'balancer-quarantine-2')).toEqual([]);
    expect(moves.filter((m) => m.reason === 'backlog').length).toBeGreaterThanOrEqual(1);
  });

  it("never folds a bisect's suspects in with the offenders", async () => {
    const ids = ['p1', 'p2', 'p3', 'p4', 'p5', 'p6'];
    start({
      maxWorkers: 2,
      loads: memoryLoads({ ...Object.fromEntries(ids.map((id) => [id, 5])), s1: 5, s2: 5, o: 5 }),
    });
    for (const id of ['s1', 's2', 'o']) {
      sim.load(id, 5);
      balancer.spawn({ id });
    }
    await wait(2_000);
    // o offends: it shares the first quarantine. Then s1 blocks its pool: the
    // bisect's suspects get a second quarantine pool, the last worker.
    sim.crash({ id: 'o', reason: 'error', pool: where('o')?.pool ?? 'balancer-1' });
    await wait(2_000);
    // A second offence doubles its quiet window: it stays in the first quarantine.
    sim.crash({ id: 'o', reason: 'error', pool: 'balancer-quarantine-1' });
    await wait(500);
    sim.block('s1');
    await wait(1_500);
    sim.unblock('s1');
    await wait(500);
    const suspects = ['s1', 's2'].filter((id) => where(id)?.pool === 'balancer-quarantine-2');
    expect(suspects.length).toBe(1);
    for (const id of ids) {
      sim.load(id, 5);
      balancer.spawn({ id });
    }
    await wait(2_000);
    const t0 = performance.now();
    const stop = reporting(ids, () => Math.round((performance.now() - t0) / 100));
    await wait(25_000);
    stop();
    expect(moves.filter((m) => m.reason === 'room')).toEqual([]);
    expect(where(suspects[0] ?? '')?.pool).toBe('balancer-quarantine-2');
    expect(where('o')?.pool).toBe('balancer-quarantine-1');
  });

  it("folds a bisect's second half back into the first when no offender is there", async () => {
    // Firefox in the same runs: a lag nobody's busy time explained split
    // the pool twice, so both quarantine pools held only suspects.
    const ids = ['p1', 'p2', 'p3', 'p4', 'p5', 'p6'];
    start({
      maxWorkers: 2,
      loads: memoryLoads({
        ...Object.fromEntries(ids.map((id) => [id, 5])),
        s1: 8,
        s2: 6,
        s3: 1,
        s4: 1,
      }),
    });
    for (const id of [...ids, 's1', 's2', 's3', 's4']) {
      sim.load(id, id === 's1' ? 8 : id === 's2' ? 6 : id.startsWith('s') ? 1 : 5);
      balancer.spawn({ id });
    }
    await wait(2_000);
    sim.block('s1');
    await wait(1_500);
    sim.unblock('s1');
    await wait(1_000);
    expect(where('s1')?.pool).toBe('balancer-quarantine-1');
    sim.block('s1');
    await wait(1_500);
    sim.unblock('s1');
    await wait(1_000);
    const second = balancer
      .placements()
      .filter((p) => p.pool === 'balancer-quarantine-2')
      .map((p) => p.id);
    expect(second.length).toBeGreaterThan(0);
    const t0 = performance.now();
    const stop = reporting(ids, () => Math.round((performance.now() - t0) / 100));
    await wait(25_000);
    stop();
    expect(
      moves
        .filter((m) => m.reason === 'room')
        .map((m) => m.id)
        .toSorted(),
    ).toEqual(second.toSorted());
    expect(moves.some((m) => m.reason === 'backlog')).toBe(true);
  });

  it('leaves the quarantines alone while nothing is behind', async () => {
    await twoQuarantines();
    await wait(20_000);
    expect(moves.filter((m) => m.reason === 'room')).toEqual([]);
  });
});

describe('the cap counts pools its moves have claimed (M3j)', () => {
  it('never opens a third pool when a full move and a backlog move want the same freed worker', async () => {
    // The File processor's fault runs on 0.1.0-next.4: the fold freed a
    // worker, and in one decision a `full` move and a `backlog` move each
    // took a new pool, as the first wasn't running yet.
    const ids = await twoQuarantines();
    for (const id of ids) sim.load(id, 14);
    const t0 = performance.now();
    const stop = reporting(ids, () => Math.round((performance.now() - t0) / 100));
    await wait(40_000);
    stop();
    expect(moves.some((m) => m.reason === 'room')).toBe(true);
    expect(moves.filter((m) => m.to === 'balancer-3')).toEqual([]);
    expect(sim.peakBalancerPools).toBeLessThanOrEqual(2);
  });
});
