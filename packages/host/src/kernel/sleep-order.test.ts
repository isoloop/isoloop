// What the kernel does with sleeping and idle isolates in one step, with
// stand-in workers and the supervision check run by hand: which go to sleep
// when a worker can't be created, what the bus is told, and which a new bus
// wakes (ADR 0001).
import { afterEach, describe, expect, it, vi } from 'vitest';
import list from '../__fixtures__/contracts';
import { holdClock, standInWorkers } from '../__fixtures__/sleep-workers';
import { createKernel, type Kernel, type KernelConfig } from '../index';

const kernels: Kernel[] = [];
afterEach(async () => {
  await Promise.all(kernels.splice(0).map((k) => k.destroy()));
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

const IDLE_MS = 1000;
const BUS = 'isoloop-bus';

function setup(config: Partial<KernelConfig> = {}) {
  const workers = standInWorkers();
  const clock = holdClock();
  const kernel = createKernel({
    workers: { isolateBootstrap: 'unused.js' },
    supervisor: { backoff: { initialMs: 1 } },
    routing: false,
    ...config,
  });
  kernels.push(kernel);
  const events: string[] = [];
  kernel.on('isolate:state', (e) => events.push(`${e.id} ${e.state}`));
  kernel.on('isolate:crash', (e) => events.push(`${e.id} crash: ${e.reason}`));
  /** Spawns an isolate that may sleep, and lets it say `ready`. */
  const running = (id: string, o: { surface?: Element; suspend?: 'never' } = {}) => {
    kernel.spawn({ id, src: 'unused.js', suspend: { whenIdle: { afterMs: IDLE_MS } }, ...o });
    workers.last(id).ready();
  };
  const state = (id: string) => kernel.isolates().find((s) => s.id === id)?.state;
  return { kernel, workers, events, running, state, ...clock };
}

const withBus = {
  contracts: { url: 'about:blank', list },
  workers: { isolateBootstrap: 'unused.js', bus: 'unused.js' },
};

describe('when a worker cannot be created', () => {
  it('idle isolates that may sleep do so at once, before the failure is handled', () => {
    const { kernel, workers, events, running } = setup();
    running('idle');
    running('busy');
    running('awake', { suspend: 'never' });
    workers.last('idle').beat(IDLE_MS);
    workers.last('busy').beat(IDLE_MS - 1);
    workers.last('awake').beat(IDLE_MS);
    events.length = 0;
    workers.refused.add('new');
    kernel.spawn({ id: 'new', src: 'unused.js' });
    // No supervision check has run: the failed start alone puts it to sleep.
    expect(events).toEqual([
      'idle suspended',
      'new crashed',
      'new crash: spawn_failed',
      'new restarting',
    ]);
    expect(workers.last('idle').got.at(-1)).toMatchObject({
      t: 'shutdown',
      p: { reason: 'suspend' },
    });
  });
});

describe('a sleeping isolate and the bus', () => {
  it('stopped while it sleeps: the bus is told a second time, and no longer keeps it as asleep', async () => {
    const { kernel, workers, running, state, check } = setup(withBus);
    const bus = workers.last(BUS);
    bus.ready();
    running('A');
    const detached = () => bus.got.filter((m) => m.t === 'detach').map((m) => m.p);
    workers.last('A').beat(IDLE_MS);
    check();
    expect(state('A')).toBe('suspended');
    const asleep = { isolateId: 'A', keepOffsets: true, wake: true, suspended: true };
    await vi.waitFor(() => expect(detached()).toEqual([asleep]));
    await kernel.stop('A');
    expect(detached()).toEqual([asleep, { isolateId: 'A', keepOffsets: true }]);
  });

  it('a new bus wakes the headless ones, and not a visual one that is out of view', async () => {
    const { kernel, workers, events, running, state, forward, check } = setup(withBus);
    workers.last(BUS).ready();
    const surface = document.createElement('div');
    surface.style.display = 'none';
    document.body.append(surface);
    running('headless');
    running('visual', { surface });
    // The page tells the kernel in its own time that the surface isn't in view.
    await vi.waitFor(() => {
      forward(IDLE_MS);
      for (const id of ['headless', 'visual']) workers.last(id).beat(IDLE_MS);
      check();
      expect([state('headless'), state('visual')]).toEqual(['suspended', 'suspended']);
    });
    await vi.waitFor(() => expect(kernel.debug.workers().live).toBe(0));
    events.length = 0;
    const old = workers.last(BUS);
    kernel.debug.crashBus();
    await vi.waitFor(() => expect(workers.last(BUS)).not.toBe(old));
    expect(events).toEqual([]);
    workers.last(BUS).ready();
    expect(events).toEqual(['headless loading']);
    expect(state('visual')).toBe('suspended');
  });
});
