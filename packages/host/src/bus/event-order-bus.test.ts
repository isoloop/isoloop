// The order of the bus's events, against stand-in bus workers: what a page
// hears first when the bus starts, restarts or fails, and when an isolate on
// the bus fails. Also what happens to a delivery when a callback throws.
import { isHostToBus } from '@isoloop/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import list, { count } from '../__fixtures__/contracts';
import { BusError, createKernel, type Kernel, type KernelConfig } from '../index';
import { DEFAULT_SUPERVISOR_CONFIG, type SupervisorConfig } from '../supervisor/machine';
import { createBusController, type BusController } from './controller';

/** A stand-in bus that answers `boot` with `ready`, carrying `p`, and runs `more` on each message `m`. */
const standInBus = (p: object = {}, more = ''): string =>
  URL.createObjectURL(
    new Blob(
      [
        `self.addEventListener('message', ({ data: m }) => {
          if (m.t === 'boot') self.postMessage({ v: 1, t: 'ready', p: ${JSON.stringify(p)} });
          ${more}
        });`,
      ],
      { type: 'text/javascript' },
    ),
  );

const kernels: Kernel[] = [];
const controllers: BusController[] = [];
/** Errors that reached the page: a callback's error must not. */
const onPage: string[] = [];
const collect = (e: ErrorEvent): void => {
  onPage.push(e.message);
  e.preventDefault();
  e.stopImmediatePropagation();
};
beforeEach(() => {
  onPage.length = 0;
  window.addEventListener('error', collect, true);
});
afterEach(async () => {
  for (const c of controllers.splice(0)) c.destroy();
  await Promise.all(kernels.splice(0).map((k) => k.destroy()));
  window.removeEventListener('error', collect, true);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const noop = (): void => {};
const record = (n: number) => ({ offset: n, value: n, ts: 0, producer: 'B' });
/** One delivery of `count.v1` with a record at each offset, whose value is the offset. */
const deliver = (seq: number, ...offsets: number[]) => ({
  v: 1,
  t: 'deliver',
  p: { topic: count.name, records: offsets.map(record), seq },
});

const until = (ok: () => boolean) => vi.waitUntil(ok, { timeout: 5000, interval: 10 });

function setup(
  bus: string,
  o: { isolateBootstrap?: string; supervisor?: KernelConfig['supervisor'] } = {},
): Kernel {
  const kernel = createKernel({
    contracts: { url: 'about:blank', list },
    workers: { isolateBootstrap: o.isolateBootstrap ?? 'about:blank', bus },
    routing: false,
    supervisor: o.supervisor ?? {},
  });
  kernels.push(kernel);
  return kernel;
}

it('`bus:ready` comes first, then what the bus found while it started', async () => {
  const kernel = setup(
    standInBus({
      quarantined: ['saved.v1/0.log'],
      degraded: 'another_tab',
      orphaned: { names: ['old.v1'], bytes: 10 },
    }),
  );
  const log: string[] = [];
  for (const event of [
    'bus:orphaned_topics',
    'bus:durability_degraded',
    'bus:recovered',
    'bus:ready',
  ] as const)
    kernel.on(event, () => log.push(event));
  await until(() => log.length === 4);
  expect(log).toEqual([
    'bus:ready',
    'bus:recovered',
    'bus:durability_degraded',
    'bus:orphaned_topics',
  ]);
});

it('a bus that starts at the second try is a first start: no `bus:restart` is reported', async () => {
  const RealWorker = globalThis.Worker;
  const bus = standInBus();
  let tries = 0;
  vi.stubGlobal(
    'Worker',
    class extends RealWorker {
      constructor(url: string | URL, opts?: WorkerOptions) {
        // `createKernel` also tries out a worker with a URL of its own.
        if (url === bus && ++tries === 1) throw new Error('no worker this time');
        super(url, opts);
      }
    },
  );
  const kernel = setup(bus, { supervisor: { backoff: { initialMs: 10 } } });
  const log: string[] = [];
  kernel.on('bus:restart', () => log.push('bus:restart'));
  kernel.on('bus:ready', (e) => log.push(e.first ? 'bus:ready, the first' : 'bus:ready'));
  await until(() => log.some((x) => x.startsWith('bus:ready')));
  expect(tries).toBe(2);
  expect(log).toEqual(['bus:ready, the first']);
  expect(kernel.inspect().snapshot().bus.restarts).toBe(0);
});

describe('a bus that goes away while an isolate is connected', () => {
  const GRANTS = { publish: [], subscribe: [] };

  /** A controller with isolate `A` connected, logging the events a test is about. */
  function connected(supervisor: Partial<SupervisorConfig>) {
    const log: string[] = [];
    const c = createBusController({
      workerUrl: standInBus(),
      contracts: { url: 'about:blank', list },
      heartbeatMs: 100,
      supervisor: { ...DEFAULT_SUPERVISOR_CONFIG, ...supervisor },
      dev: false,
      events: {
        ready: noop,
        recovered: noop,
        degraded: noop,
        crash: noop,
        restart: () => log.push('restart'),
        failed: () => log.push('failed'),
        metrics: noop,
        // As the kernel answers it.
        reattach: (id) => {
          log.push(`reattach ${id}`);
          c.connect(id, GRANTS, { reattach: true });
        },
        wake: noop,
        seed: noop,
        orphaned: noop,
      },
    });
    controllers.push(c);
    c.connect('A', GRANTS);
    return { c, log };
  }

  it('a restart is reported before the isolates are connected again', async () => {
    const { c, log } = connected({ backoff: { initialMs: 10, factor: 1, maxMs: 10 } });
    c.crash();
    await until(() => log.length === 2);
    expect(log).toEqual(['restart', 'reattach A']);
  });

  it('a failure is reported before the isolates are told that the bus is gone', async () => {
    const { c, log } = connected({ strategy: 'never' });
    c.crash();
    await until(() => log.length === 2);
    expect(log).toEqual(['failed', 'reattach A']);
  });
});

it('a publish made from `bus:failed` rejects, as one made afterwards does', async () => {
  const kernel = setup(standInBus(), { supervisor: { strategy: 'never' } });
  const log: string[] = [];
  const publish = (when: string): Promise<void> =>
    kernel.publish(count, 1).then(
      () => void log.push(`${when}: sent`),
      (e: unknown) => void log.push(`${when}: ${e instanceof BusError ? e.code : String(e)}`),
    );
  kernel.on('bus:failed', () => void publish('inside'));
  kernel.debug.crashBus();
  await publish('afterwards');
  expect(log).toEqual(['inside: bus_unavailable', 'afterwards: bus_unavailable']);
});

it("a failed isolate's bus connection is closed before `isolate:failed` is reported", async () => {
  // Recorded where it's sent: where it arrives, another port's messages may overtake it.
  const sent = vi.spyOn(Worker.prototype, 'postMessage');
  const detached = (): string[] =>
    sent.mock.calls.flatMap(([m]) => (isHostToBus(m) && m.t === 'detach' ? [m.p.isolateId] : []));
  // Its render format is one no host speaks, so it fails at its first start.
  const bootstrap = new URL('../__fixtures__/bogus-fmt-bootstrap.ts', import.meta.url).href;
  const kernel = setup(standInBus(), {
    isolateBootstrap: `${bootstrap}?worker_file&type=module`,
  });
  const atFailed: string[][] = [];
  kernel.on('isolate:failed', () => atFailed.push(detached()));
  kernel.spawn({ id: 'A', src: '/never-imported.ts' });
  await until(() => atFailed.length > 0);
  expect(atFailed).toEqual([['A']]);
});

it('a kernel.subscribe callback that throws is logged, and gets the records after it', async () => {
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  // Three records in one delivery, then a last one on its own.
  const deliveries = [deliver(1, 0, 1, 2), deliver(2, 3)];
  const kernel = setup(
    standInBus(
      {},
      `if (m.t === 'attach') m.p.port.onmessage = (e) => {
        if (e.data.t === 'subscribe')
          for (const d of ${JSON.stringify(deliveries)}) m.p.port.postMessage(d);
      };`,
    ),
  );
  const bug = new Error('callback bug');
  const got: number[] = [];
  kernel.subscribe(count, (r) => {
    got.push(r.value);
    if (r.value === 0) throw bug;
  });
  await until(() => got.includes(3));
  expect(got).toEqual([0, 1, 2, 3]);
  expect(error.mock.calls).toEqual([['[isoloop] kernel.subscribe handler threw', bug]]);
  expect(onPage).toEqual([]);
});
