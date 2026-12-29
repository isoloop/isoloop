// What the kernel does with sleeping and idle isolates in one step, with
// stand-in workers and the supervision check run by hand: which go to sleep
// when a worker can't be created, what the bus is told, and which a new bus
// wakes (ADR 0001).
import { afterEach, describe, expect, it, vi } from 'vitest';
import list from '../__fixtures__/contracts';
import { holdClock, holdView, standInWorkers } from '../__fixtures__/sleep-workers';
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
  const view = holdView();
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
  /** Spawns an isolate that may sleep, and lets it say `ready`; a visual one is out of view. */
  const running = (id: string, o: { visual?: true; suspend?: 'never' } = {}) => {
    const surface = o.visual ? document.createElement('div') : undefined;
    if (surface) document.body.append(surface);
    kernel.spawn({
      id,
      src: 'unused.js',
      suspend: o.suspend ?? { whenIdle: { afterMs: IDLE_MS } },
      ...(surface ? { surface } : {}),
    });
    workers.last(id).ready();
    if (surface) view.show(id, false);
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
    const { kernel, workers, events, running, forward } = setup();
    const idle = ['headless 1', 'visual', 'headless 2'];
    running('headless 1');
    running('visual', { visual: true });
    running('headless 2');
    running('busy');
    running('awake', { suspend: 'never' });
    forward(IDLE_MS);
    for (const id of [...idle, 'awake']) workers.last(id).beat(IDLE_MS);
    workers.last('busy').beat(IDLE_MS - 1);
    events.length = 0;
    workers.refused.add('new');
    kernel.spawn({ id: 'new', src: 'unused.js' });
    // No supervision check has run: the failed start alone puts them to sleep.
    expect(events).toEqual([
      ...idle.map((id) => `${id} suspended`),
      'new crashed',
      'new crash: spawn_failed',
      'new restarting',
    ]);
    for (const id of idle)
      expect(workers.last(id).got.at(-1)).toMatchObject({
        t: 'shutdown',
        p: { reason: 'suspend' },
      });
    // And again for the next one that fails.
    workers.last('busy').beat(IDLE_MS);
    events.length = 0;
    workers.refused.add('newer');
    kernel.spawn({ id: 'newer', src: 'unused.js' });
    expect(events[0]).toBe('busy suspended');
  });
});

describe('sleeping isolates and the bus', () => {
  const ids = ['headless 1', 'visual', 'headless 2'];
  /** The three isolates, and `sleep`, which puts them to sleep and waits until their workers are gone. */
  function sleepers() {
    const o = setup(withBus);
    o.workers.last(BUS).ready();
    for (const id of ids) o.running(id, id === 'visual' ? { visual: true } : {});
    const sleep = async () => {
      o.forward(IDLE_MS);
      const awake = ids.filter((id) => o.state(id) === 'running');
      for (const id of ids) o.workers.last(id).beat(IDLE_MS);
      o.check();
      expect(ids.map(o.state)).toEqual(ids.map(() => 'suspended'));
      // Each to the worker it runs in now, however often it has slept.
      for (const id of awake) expect(o.workers.last(id).got.at(-1)?.t).toBe('shutdown');
      await vi.waitFor(() => expect(o.kernel.debug.workers().live).toBe(0));
    };
    return { ...o, sleep };
  }

  it('stopped while it sleeps: the bus is told a second time, and no longer keeps it as asleep', async () => {
    const { kernel, workers, sleep } = sleepers();
    const bus = workers.last(BUS);
    const detached = (id: string) =>
      bus.got.filter((m) => m.t === 'detach' && m.p['isolateId'] === id).map((m) => m.p);
    await sleep();
    for (const isolateId of ids) {
      // Records wake only the headless ones.
      const asleep = {
        isolateId,
        keepOffsets: true,
        suspended: true,
        ...(isolateId === 'visual' ? {} : { wake: true }),
      };
      expect(detached(isolateId)).toEqual([asleep]);
      // Told before `stop` returns, so before a new isolate can take the id.
      void kernel.stop(isolateId);
      expect(detached(isolateId)).toEqual([asleep, { isolateId, keepOffsets: true }]);
    }
  });

  it('each new bus wakes the headless ones, and not a visual one that is out of view', async () => {
    const { kernel, workers, events, state, sleep } = sleepers();
    for (let i = 0; i < 2; i++) {
      // oxlint-disable-next-line no-await-in-loop -- one restart after the other
      await sleep();
      events.length = 0;
      const old = workers.last(BUS);
      kernel.debug.crashBus();
      // oxlint-disable-next-line no-await-in-loop -- as above
      await vi.waitFor(() => expect(workers.last(BUS)).not.toBe(old));
      expect(events).toEqual([]);
      workers.last(BUS).ready();
      expect(events).toEqual(['headless 1 loading', 'headless 2 loading']);
      expect(state('visual')).toBe('suspended');
      for (const id of ['headless 1', 'headless 2']) workers.last(id).ready();
    }
  });
});
