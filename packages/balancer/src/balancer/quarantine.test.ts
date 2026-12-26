import { describe, expect, it } from 'vitest';
import { balancer, moves, sim, spikeTwice, start, useSim, wait, where } from '../../test/setup';
import { memoryLoads } from '../../test/sim';

useSim();

describe('spikes and quarantine', () => {
  it('notes a first spike, quarantines on a second within 60 s, and lets it back once steady', async () => {
    start({ loads: memoryLoads({ a: 5, s: 5 }) });
    const spikes: unknown[] = [];
    balancer.on('spike', (e) => spikes.push(e));
    sim.load('a', 5);
    sim.load('s', 5);
    balancer.spawn({ id: 'a' });
    balancer.spawn({ id: 's' });
    await wait(1_000);
    sim.burst('s', 300);
    await wait(300);
    // One long task is only noted: nothing moves.
    expect(moves).toEqual([]);
    expect(spikes).toEqual([
      expect.objectContaining({ id: 's', pool: 'balancer-1', action: 'noted' }),
    ]);
    await wait(1_000);
    sim.burst('s', 300);
    await wait(300);
    expect(spikes.at(-1)).toMatchObject({ id: 's', action: 'quarantined' });
    expect(moves).toEqual([
      { id: 's', from: 'balancer-1', to: 'balancer-quarantine-1', reason: 'spike' },
    ]);
    expect(where('a')?.pool).toBe('balancer-1');
    await wait(31_000);
    expect(moves.at(-1)).toEqual({
      id: 's',
      from: 'balancer-quarantine-1',
      to: 'balancer-1',
      reason: 'steady',
    });
  });

  it('lets a heavy offender out after its quiet window, whatever its load (Q18)', async () => {
    start({ loads: memoryLoads({ a: 5, s: 5 }) });
    sim.load('a', 5);
    sim.load('s', 5);
    balancer.spawn({ id: 'a' });
    balancer.spawn({ id: 's' });
    await wait(1_000);
    await spikeTwice('s');
    expect(where('s')?.state).toBe('quarantined');
    // Heavy but quiet: no spike, no crash.
    sim.load('s', 45);
    await wait(31_000);
    expect(moves.at(-1)).toMatchObject({
      id: 's',
      from: 'balancer-quarantine-1',
      reason: 'steady',
    });
    expect(where('s')?.state).toBe('placed');
  });

  it('keeps a quiet offender in quarantine, flagged at the cap, until a pool has room', async () => {
    start({ maxWorkers: 1, loads: memoryLoads({ a: 50, s: 5 }) });
    sim.load('a', 50);
    sim.load('s', 5);
    balancer.spawn({ id: 'a' });
    balancer.spawn({ id: 's' });
    await wait(1_000);
    await spikeTwice('s');
    expect(where('s')?.state).toBe('quarantined');
    sim.load('s', 30);
    await wait(31_000);
    // 50 + 30 is over the 60 % headroom, and maxWorkers 1 allows no second pool.
    expect(where('s')).toMatchObject({ pool: 'balancer-quarantine-1', atCap: true });
    sim.load('a', 10);
    await wait(5_000);
    expect(where('s')).toMatchObject({ pool: 'balancer-1', state: 'placed' });
    expect(where('s')?.atCap).toBeUndefined();
  });

  it('doubles the steady window on each re-offence, then keeps a repeat offender apart', async () => {
    start({ loads: memoryLoads({ a: 5, s: 5 }) });
    sim.load('a', 5);
    sim.load('s', 5);
    balancer.spawn({ id: 'a' });
    balancer.spawn({ id: 's' });
    await wait(1_000);
    const backAfter: number[] = [];
    // Rounds one after another, in fake time.
    /* oxlint-disable no-await-in-loop */
    for (let round = 0; round < 3; round++) {
      await spikeTwice('s');
      expect(where('s')?.state).toBe('quarantined');
      const t = performance.now();
      while (where('s')?.state !== 'placed') await wait(500);
      backAfter.push(Math.round((performance.now() - t) / 1000));
      await wait(1_000);
    }
    /* oxlint-enable no-await-in-loop */
    expect(backAfter[0]).toBeGreaterThanOrEqual(30);
    expect(backAfter[1]).toBeGreaterThanOrEqual(60);
    expect(backAfter[2]).toBeGreaterThanOrEqual(120);
    await spikeTwice('s');
    expect(where('s')).toMatchObject({ pool: 'balancer-quarantine-1', state: 'kept-apart' });
    await wait(600_000);
    expect(where('s')?.state).toBe('kept-apart');
  });

  it('a spike in the quarantine never touches the healthy pools', async () => {
    start({ loads: memoryLoads({ a: 5, b: 5 }) });
    for (const id of ['a', 'b']) {
      sim.load(id, 5);
      balancer.spawn({ id });
    }
    sim.load('n', 5);
    balancer.spawn({ id: 'n' });
    await wait(1_000);
    // Twice: an offender now, it stays its 30 s instead of leaving once measured.
    await spikeTwice('n');
    await wait(5_000);
    expect(moves).toEqual([]);
    expect(where('a')?.pool).toBe('balancer-1');
  });

  it('quarantines a member whose own fatal error crashed it', async () => {
    start({ loads: memoryLoads({ a: 5, e: 5 }) });
    balancer.spawn({ id: 'a' });
    balancer.spawn({ id: 'e' });
    // The real kernel emits this when the isolate sends a fatal `error`.
    sim.crash({ id: 'e', reason: 'error', pool: 'balancer-1' });
    await wait(100);
    expect(moves).toEqual([
      { id: 'e', from: 'balancer-1', to: 'balancer-quarantine-1', reason: 'crash' },
    ]);
  });
});

describe('a pool killed for blocking', () => {
  it('bisects to the member that blocks; the others end up placed', async () => {
    start({ loads: memoryLoads({ a: 5, b: 5, c: 5, d: 5 }) });
    for (const id of ['a', 'b', 'c', 'd']) {
      sim.load(id, 5);
      balancer.spawn({ id });
    }
    await wait(1_000);
    sim.block('c');
    await wait(30_000);
    expect(moves.some((m) => m.reason === 'bisect')).toBe(true);
    expect(where('c')?.state).toMatch(/quarantined|kept-apart/);
    // The culprit is found within log2(4) kills, and the bisect moved at most n - 1 others.
    expect(
      new Set(moves.filter((m) => m.reason === 'bisect').map((m) => m.id)).size,
    ).toBeLessThanOrEqual(3);
    sim.unblock('c');
    await wait(400_000);
    for (const id of ['a', 'b', 'd']) expect(where(id)?.state).toBe('placed');
    expect(where('c')?.pool).toMatch(/^balancer-quarantine/);
  });
});

describe('when busyMs explains too little', () => {
  it('bisects instead of moving the busiest member, and keeps the others away from the culprit', async () => {
    start({ loads: memoryLoads({ a: 1, b: 1, c: 1, d: 1 }) });
    for (const id of ['a', 'b', 'c', 'd']) {
      sim.load(id, 5);
      balancer.spawn({ id });
    }
    // a looks busiest, but c costs its worker 70 % that busyMs doesn't show.
    sim.load('a', 8);
    sim.hidden('c', 70);
    await wait(8_000);
    expect(moves.length).toBeGreaterThan(0);
    expect(moves[0]?.reason).toBe('bisect');
    expect(moves.some((m) => m.reason === 'sustained' && m.id === 'a')).toBe(false);
    // Quiet is enough to leave quarantine (Q18), so c comes back after each
    // window, is found again, and stays apart in the end; the move budget
    // (M3i, 3 moves for load in 5 min) also slows how often it comes back.
    await wait(600_000);
    expect(where('c')?.state).toMatch(/quarantined|kept-apart/);
    expect(moves.filter((m) => m.id === 'c' && m.reason === 'steady').length).toBeLessThanOrEqual(
      3,
    );
    expect(where('c')?.pool).toMatch(/^balancer-quarantine-/);
    const cPool = where('c')?.pool;
    for (const id of ['a', 'b', 'd']) {
      expect(where(id)?.state).toBe('placed');
      expect(where(id)?.pool).not.toBe(cPool);
    }
  });

  it('shows an isolate a bisect moved into quarantine as measuring, and lets it out as measured', async () => {
    start({ loads: memoryLoads({ a: 1, b: 1, c: 1, d: 1 }) });
    for (const id of ['a', 'b', 'c', 'd']) {
      sim.load(id, 5);
      balancer.spawn({ id });
    }
    sim.hidden('c', 70);
    await wait(8_000);
    // The move in keeps the bisect reason; the state says why it's there.
    const moved = moves.filter((m) => m.reason === 'bisect');
    expect(moved.length).toBeGreaterThan(0);
    const states = balancer.placements().filter((p) => p.pool.startsWith('balancer-quarantine-'));
    const others = states.filter((p) => p.id !== 'c');
    expect(others.length).toBeGreaterThan(0);
    expect(others.every((p) => p.state === 'measuring')).toBe(true);
    await wait(120_000);
    const out = moves.filter((m) => m.from.startsWith('balancer-quarantine-') && m.id !== 'c');
    expect(out.length).toBeGreaterThan(0);
    expect(out.every((m) => m.reason === 'measured')).toBe(true);
  });

  it('bisects on a second spike that busyMs does not explain', async () => {
    start({ loads: memoryLoads({ a: 1, b: 1, c: 1, d: 1 }) });
    for (const id of ['a', 'b', 'c', 'd']) {
      sim.load(id, 5);
      balancer.spawn({ id });
    }
    await wait(1_000);
    sim.hidden('d', 200);
    await wait(150);
    sim.hidden('d', 0);
    await wait(500);
    // A first unexplained spike is only noted (M3i); the pool's second bisects.
    expect(moves).toEqual([]);
    sim.hidden('d', 200);
    await wait(100);
    sim.hidden('d', 0);
    await wait(500);
    expect(moves.map((m) => m.reason)).toEqual(['bisect', 'bisect']);
  });
});

describe('spikes from the data (M3i)', () => {
  it('a one-off spike on each member in turn never quarantines anyone', async () => {
    const ids = ['a', 'b', 'c', 'd'];
    start({ loads: memoryLoads(Object.fromEntries(ids.map((id) => [id, 5]))) });
    const spikes: { id: string; action: string }[] = [];
    balancer.on('spike', (e) => spikes.push({ id: e.id, action: e.action }));
    for (const id of ids) {
      sim.load(id, 5);
      balancer.spawn({ id });
    }
    await wait(1_000);
    /* oxlint-disable no-await-in-loop */
    for (const id of ids) {
      sim.burst(id, 300);
      await wait(2_000);
    }
    /* oxlint-enable no-await-in-loop */
    expect(moves).toEqual([]);
    expect(spikes).toEqual(ids.map((id) => ({ id, action: 'noted' })));
  });

  it('a second spike more than 60 s after the first is a first again', async () => {
    start({ loads: memoryLoads({ a: 5, s: 5 }) });
    for (const id of ['a', 's']) {
      sim.load(id, 5);
      balancer.spawn({ id });
    }
    await wait(1_000);
    sim.burst('s', 300);
    await wait(61_000);
    sim.burst('s', 300);
    await wait(300);
    expect(moves).toEqual([]);
  });
});

describe('offences decay (M3j)', () => {
  it('a quiet offender back in a pool loses its offence: the next window is 30 s again', async () => {
    start({ loads: memoryLoads({ a: 5, s: 5 }) });
    sim.load('a', 5);
    sim.load('s', 5);
    balancer.spawn({ id: 'a' });
    balancer.spawn({ id: 's' });
    await wait(1_000);
    const backAfter: number[] = [];
    /* oxlint-disable no-await-in-loop */
    for (let round = 0; round < 3; round++) {
      await spikeTwice('s');
      expect(where('s')?.state).toBe('quarantined');
      const t = performance.now();
      while (where('s')?.state !== 'placed') await wait(500);
      backAfter.push(Math.round((performance.now() - t) / 1000));
      // Quiet back in its pool, and past the move budget's 5 minutes: without
      // decay, the next window would be twice as long.
      await wait(300_000);
    }
    /* oxlint-enable no-await-in-loop */
    for (const s of backAfter) {
      expect(s).toBeGreaterThanOrEqual(30);
      expect(s).toBeLessThan(60);
    }
  });

  it('caps the quiet window at 2 minutes', async () => {
    start({ loads: memoryLoads({ a: 5, s: 5 }), quarantine: { maxReturns: 10 } });
    sim.load('a', 5);
    sim.load('s', 5);
    balancer.spawn({ id: 'a' });
    balancer.spawn({ id: 's' });
    await wait(1_000);
    await spikeTwice('s');
    // Three more offences in the quarantine: 4 in all, so 240 s uncapped.
    /* oxlint-disable no-await-in-loop */
    for (let i = 0; i < 3; i++) {
      sim.crash({ id: 's', reason: 'error', pool: 'balancer-quarantine-1' });
      await wait(500);
    }
    /* oxlint-enable no-await-in-loop */
    expect(where('s')?.state).toBe('quarantined');
    const t = performance.now();
    // oxlint-disable-next-line no-await-in-loop
    while (where('s')?.state !== 'placed') await wait(500);
    const back = (performance.now() - t) / 1000;
    expect(back).toBeGreaterThanOrEqual(119);
    expect(back).toBeLessThan(125);
  });
});

describe('a bisect only with a quarantine pool of its own (M3j)', () => {
  it("doesn't put suspects with an offender at the cap: the pool stays, its members are behind", async () => {
    const ids = ['a', 'b', 'c', 'd'];
    start({
      maxWorkers: 1,
      loads: memoryLoads(Object.fromEntries([...ids, 'o'].map((id) => [id, 5]))),
    });
    for (const id of [...ids, 'o']) {
      sim.load(id, 5);
      balancer.spawn({ id });
    }
    await wait(1_000);
    await spikeTwice('o');
    expect(where('o')).toMatchObject({ pool: 'balancer-quarantine-1', state: 'quarantined' });
    const behind = new Set<string>();
    balancer.on('behind', (e) => behind.add(e.id));
    sim.block('c');
    await wait(5_000);
    expect(moves.filter((m) => m.reason === 'bisect')).toEqual([]);
    expect([...behind].toSorted()).toEqual(ids);
    expect(where('c')).toMatchObject({ pool: 'balancer-1', behind: true });
    sim.unblock('c');
  });

  it('bisects into an empty quarantine as before', async () => {
    const ids = ['a', 'b', 'c', 'd'];
    start({ maxWorkers: 1, loads: memoryLoads(Object.fromEntries(ids.map((id) => [id, 5]))) });
    for (const id of ids) {
      sim.load(id, 5);
      balancer.spawn({ id });
    }
    await wait(1_000);
    sim.block('c');
    await wait(3_000);
    const bisected = moves.filter((m) => m.reason === 'bisect');
    expect(bisected.length).toBeGreaterThan(0);
    expect(bisected.every((m) => m.to === 'balancer-quarantine-1')).toBe(true);
    sim.unblock('c');
  });
});
