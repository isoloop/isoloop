import { describe, expect, it } from 'vitest';
import { balancer, moves, reporting, sim, start, useSim, wait, where } from '../../test/setup';
import { memoryLoads } from '../../test/sim';
import type { BalancerOptions } from './types';

useSim();

/** `a` in balancer-1, `h` alone in balancer-2. */
const twoApart = (opts: BalancerOptions = {}): void => {
  start({ loads: memoryLoads({ a: 5, h: 70 }), ...opts });
  sim.load('a', 5);
  sim.load('h', 70);
  balancer.spawn({ id: 'a' });
  balancer.spawn({ id: 'h' });
  expect(where('h')?.pool).toBe('balancer-2');
};

describe('packing back (M3i)', () => {
  it('moves a quiet member alone in its pool into another, freeing its worker, and stays put', async () => {
    twoApart();
    await wait(5_000);
    sim.load('h', 5);
    // Quiet for 60 s first.
    await wait(50_000);
    expect(moves).toEqual([]);
    await wait(20_000);
    expect(moves).toHaveLength(1);
    expect(moves[0]?.reason).toBe('pack');
    expect(new Set(balancer.placements().map((p) => p.pool)).size).toBe(1);
    expect(sim.pools()).toHaveLength(1);
    // 10 % together: far under every line, so it doesn't move again.
    await wait(600_000);
    expect(moves).toHaveLength(1);
  });

  it('packs a member whose backlog holds steady while work arrives (M3j)', async () => {
    twoApart();
    await wait(5_000);
    sim.load('h', 5);
    // Never 0 with files arriving, but not rising.
    const stop = reporting(['a', 'h'], () => 3);
    await wait(120_000);
    stop();
    expect(moves.map((m) => m.reason)).toEqual(['pack']);
    expect(new Set(balancer.placements().map((p) => p.pool)).size).toBe(1);
  });

  it('never packs a member whose backlog rose over the 60 s, and not at all when turned off', async () => {
    twoApart();
    sim.load('h', 5);
    const t0 = performance.now();
    // Slowly enough that no 10 s window is a backlog move's trigger for long.
    const stop = reporting(['h'], () => 3 + Math.floor((performance.now() - t0) / 20_000));
    await wait(120_000);
    stop();
    expect(moves.filter((m) => m.reason === 'pack')).toEqual([]);
    balancer.dispose();
    sim.dispose();
    twoApart({ pack: { enabled: false } });
    sim.load('h', 5);
    await wait(300_000);
    expect(moves).toEqual([]);
  });

  it("doesn't pack when the two together would reach 40 %", async () => {
    twoApart();
    sim.load('a', 20);
    sim.load('h', 25);
    await wait(300_000);
    expect(moves).toEqual([]);
  });
});

describe('packing whole pools (M3j)', () => {
  it('empties a quiet pool of several members into another, one member a minute, and stays put', async () => {
    // Two pools of two after a busy spell, now light enough for one.
    start({ loads: memoryLoads({ a: 30, b: 25, c: 30, d: 25 }) });
    for (const id of ['a', 'b', 'c', 'd']) {
      sim.load(id, 30);
      balancer.spawn({ id });
    }
    expect(new Set(balancer.placements().map((p) => p.pool)).size).toBe(2);
    await wait(5_000);
    for (const id of ['a', 'b', 'c', 'd']) sim.load(id, 5);
    await wait(200_000);
    expect(moves.map((m) => m.reason)).toEqual(['pack', 'pack']);
    // The second move finishes what the first started.
    expect(moves[0]?.from).toBe(moves[1]?.from);
    expect(moves[0]?.to).toBe(moves[1]?.to);
    expect(new Set(balancer.placements().map((p) => p.pool)).size).toBe(1);
    expect(sim.pools()).toHaveLength(1);
    await wait(600_000);
    expect(moves).toHaveLength(2);
  });
});
