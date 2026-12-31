// What the kernel shows of its isolates, and what an inspector may do to them,
// with stand-in workers.
import { MAX_BLOCK_MS } from '@isoloop/protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';
import list from '../__fixtures__/respond-contracts';
import { holdClock, standInWorkers } from '../__fixtures__/sleep-workers';
import { createKernel, type Kernel, type KernelConfig } from '../index';

const isolateBootstrap = 'unused.js';
const src = 'unused.js';
const kernels: Kernel[] = [];
afterEach(async () => {
  await Promise.all(kernels.splice(0).map((k) => k.destroy()));
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

function setup(config: Partial<KernelConfig> = {}) {
  const workers = standInWorkers();
  const kernel = createKernel({ workers: { isolateBootstrap }, routing: false, ...config });
  kernels.push(kernel);
  return { kernel, workers };
}
const surface = (): HTMLElement => {
  const el = document.createElement('div');
  document.body.append(el);
  return el;
};

describe('snapshots', () => {
  it('leave out what an isolate does not have, and show the rest', () => {
    const clock = holdClock();
    const { kernel: k, workers } = setup({ supervisor: { strategy: 'never' } });
    k.spawn({ id: 'A', src });
    const at = performance.now();
    expect(k.isolates()).toStrictEqual([
      { id: 'A', state: 'loading', lastBeatAt: at, lagMs: 0, restarts: 0, dropped: 0 },
    ]);
    const a = workers.last('A');
    a.ready();
    clock.forward(7);
    a.say('beat', {
      lagMs: 3,
      idle: { sinceDeliveryMs: 0, inFlight: 0, holds: [{ ageMs: 1, at: 'x' }], busyMs: 0 },
    });
    a.say('nope');
    const shown = k.spawn({ id: 'V', src, surface: surface(), pool: 'p' }).snapshot();
    expect(shown).toMatchObject({ id: 'V', pool: 'p' });
    expect(shown.surface).toBeTypeOf('object');
    expect(k.isolates()[0]).toStrictEqual({
      id: 'A',
      state: 'running',
      lastBeatAt: at + 7,
      lagMs: 3,
      restarts: 0,
      dropped: 1,
      holds: [{ ageMs: 1, at: 'x' }],
      busyMs: 0,
    });
    a.beat();
    expect(k.isolates()[0]).not.toHaveProperty('holds');
    a.say('error', { fatal: true, message: 'broke' });
    expect(k.isolates()[0]).toMatchObject({ state: 'failed', error: 'broke' });
    expect(k.isolates()[0]).toHaveProperty('reason');
  });

  it('of a pool: every grant once, one warning for a shared document, and whether it runs', async () => {
    const { kernel: k, workers } = setup();
    const grants = { publish: ['a', 'b'], subscribe: ['c'] };
    k.spawn({ id: '1', src, pool: 'p', grants });
    k.spawn({ id: '2', src, pool: 'p' });
    k.spawn({ id: 'own', src });
    const plain = {
      name: 'p',
      members: ['1', '2'],
      running: true,
      grants,
      sharesDocument: false,
    };
    expect(k.pools()).toEqual([plain]);
    k.spawn({
      id: '3',
      src,
      pool: 'p',
      surface: surface(),
      grants: { publish: ['b', 'e'], subscribe: ['c', 'd'], navigate: true },
    });
    expect(k.pools()).toEqual([
      {
        ...plain,
        members: ['1', '2', '3'],
        grants: { publish: ['a', 'b', 'e'], subscribe: ['c', 'd'], navigate: true },
        sharesDocument: true,
        warning: "Members of this pool can read each other's DOM and input.",
      },
    ]);
    // What a pool's members may do isn't added to a manifest.
    expect(grants).toEqual({ publish: ['a', 'b'], subscribe: ['c'] });
    workers.refused.add('pool:q');
    k.spawn({ id: '4', src, pool: 'q' });
    expect(k.pools()[1]).toMatchObject({ name: 'q', running: false });
  });

  it('of a pool leave out a member from the moment it stops', () => {
    const { kernel: k } = setup();
    k.spawn({ id: '1', src, pool: 'p' });
    k.spawn({ id: '2', src, pool: 'p' });
    const seen: string[][] = [];
    k.on('isolate:state', (e) => {
      if (e.state === 'stopped') seen.push(k.pools().flatMap((p) => p.members));
    });
    void k.stop('1');
    void k.stop('2');
    expect(seen).toEqual([['2'], []]);
  });
});

describe('an inspector', () => {
  it("acts through the page's kernel, so a method the page replaced counts", async () => {
    const { kernel: k } = setup();
    k.spawn({ id: 'A', src, pool: 'p' });
    const restart = vi.spyOn(k, 'restart').mockResolvedValue();
    const pools = vi.spyOn(k, 'pools').mockReturnValue([]);
    await k.inspect().restart('A');
    expect(restart.mock.calls).toEqual([['A']]);
    expect(k.inspect().snapshot().pools).toEqual([]);
    expect(pools).toHaveBeenCalledTimes(1);
  });

  it('gets an error for an unknown isolate, whatever it asks', async () => {
    const { kernel: k } = setup();
    const restart = vi.spyOn(k, 'restart');
    const i = k.inspect();
    await expect(i.restart('X')).rejects.toThrow(/^No isolate "X"$/);
    await expect(i.kill('X')).rejects.toThrow(/^No isolate "X"$/);
    await expect(i.block('X', 1)).rejects.toThrow(/^No isolate "X"$/);
    expect(restart).not.toHaveBeenCalled();
  });

  it('blocks for at most 10 s, and never for less than nothing', async () => {
    const { kernel: k, workers } = setup();
    k.spawn({ id: 'A', src });
    const i = k.inspect();
    await i.block('A', 5);
    await i.block('A', -5);
    await i.block('A', 1e9);
    const blocks = workers.last('A').got.filter((m) => m.t === 'block');
    expect(blocks.map((m) => m.p)).toEqual([{ ms: 5 }, { ms: 0 }, { ms: MAX_BLOCK_MS }]);
  });

  it('kills an isolate as a crash of its worker, and leaves one without a worker alone', async () => {
    const { kernel: k } = setup({ supervisor: { strategy: 'never' } });
    const crashes: unknown[] = [];
    k.on('isolate:crash', (e) => crashes.push(e));
    k.spawn({ id: 'A', src });
    const i = k.inspect();
    await i.kill('A');
    await i.kill('A');
    expect(crashes).toEqual([
      { id: 'A', reason: 'worker_error', message: 'killed through the inspection feed' },
    ]);
  });

  it("sees the bus's state from its start, and none without contracts", () => {
    const { kernel: k, workers } = setup({
      contracts: { url: 'about:blank', list },
      workers: { isolateBootstrap, bus: 'bus.js' },
      bus: { delivery: { max: 7 } },
    });
    const state = () => k.inspect().snapshot().bus;
    expect(state().state).toBe('loading');
    expect(state().delivery).toEqual({ windowMs: 1, max: 7 });
    workers.last('isoloop-bus').say('ready', { engine: 'x', storage: 'memory', restored: [] });
    expect(state().state).toBe('running');
    expect(setup().kernel.inspect().snapshot().bus.state).toBe('none');
  });
});
