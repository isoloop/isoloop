// The order of the bus's events, against stand-in bus workers: what a page
// hears first when the bus starts, restarts or fails, and when an isolate on
// the bus fails. Also what happens to a delivery when a callback throws.
import { isHostToBus } from '@isoloop/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import list, { count } from '../__fixtures__/contracts';
import { BusError, createKernel, type Kernel, type KernelConfig } from '../index';
import { DEFAULT_SUPERVISOR_CONFIG, type SupervisorConfig } from '../supervisor/machine';
import { createBusController } from './controller';
import type { BusController } from './controller-types';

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
    supervisor: { backoff: { initialMs: 10 }, ...o.supervisor },
  });
  kernels.push(kernel);
  return kernel;
}

it('`bus:ready` comes first, then what the bus found, at its first start and after a restart', async () => {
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
  const started = async (): Promise<void> => {
    await until(() => log.length === 4);
    expect(log.splice(0)).toEqual([
      'bus:ready',
      'bus:recovered',
      'bus:durability_degraded',
      'bus:orphaned_topics',
    ]);
  };
  await started();
  kernel.debug.crashBus();
  await started();
});

it('a bus that starts only at the third try is a first start: no `bus:restart` is reported', async () => {
  const RealWorker = globalThis.Worker;
  const bus = standInBus();
  let tries = 0;
  vi.stubGlobal(
    'Worker',
    class extends RealWorker {
      constructor(url: string | URL, opts?: WorkerOptions) {
        // `createKernel` also tries out a worker with a URL of its own.
        if (url === bus && ++tries <= 2) throw new Error('no worker this time');
        super(url, opts);
      }
    },
  );
  const kernel = setup(bus);
  const log: string[] = [];
  kernel.on('bus:restart', () => log.push('bus:restart'));
  kernel.on('bus:ready', (e) => log.push(e.first ? 'bus:ready, the first' : 'bus:ready'));
  const inspector = kernel.inspect();
  await until(() => log.some((x) => x.startsWith('bus:ready')));
  expect(tries).toBe(3);
  expect(log.splice(0)).toEqual(['bus:ready, the first']);
  expect(inspector.snapshot().bus.restarts).toBe(0);
  // From here on, one that crashes is started again.
  kernel.debug.crashBus();
  await until(() => log.some((x) => x.startsWith('bus:ready')));
  expect(log).toEqual(['bus:restart', 'bus:ready']);
  expect(inspector.snapshot().bus.restarts).toBe(1);
});

describe('a bus that goes away while isolates and a pool are connected', () => {
  const GRANTS = { publish: [], subscribe: [] };

  /** A controller with isolates `A` and `B` and pool `p` connected, logging the events a test is about. */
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
    c.connect('B', GRANTS);
    c.connectHub('p', (_port, reattach) => {
      if (reattach) log.push('reattach pool p');
    });
    return { c, log };
  }

  const TOLD = ['reattach A', 'reattach B', 'reattach pool p'];
  const backoff = { initialMs: 10, factor: 1, maxMs: 10 };

  it('each restart is reported before they are connected again', async () => {
    const { c, log } = connected({ backoff });
    const crash = async (): Promise<void> => {
      c.crash();
      await until(() => log.length === 4);
      expect(log.splice(0)).toEqual(['restart', ...TOLD]);
    };
    await crash();
    await crash();
  });

  it('a failure is reported before they are told that the bus is gone', async () => {
    const { c, log } = connected({ strategy: 'never' });
    c.crash();
    await until(() => log.length === 4);
    expect(log).toEqual(['failed', ...TOLD]);
  });

  it('so is a failure after a restart', async () => {
    const { c, log } = connected({ backoff, maxRestarts: 1 });
    c.crash();
    await until(() => log.length === 4);
    log.length = 0;
    c.crash();
    await until(() => log.length === 4);
    expect(log).toEqual(['failed', ...TOLD]);
  });
});

it('a publish made from `bus:failed` rejects, as those made before and after it do', async () => {
  const kernel = setup(standInBus(), { supervisor: { strategy: 'never' } });
  const log: string[] = [];
  const publish = (when: string): Promise<void> =>
    kernel.publish(count, 1).then(
      () => void log.push(`${when}: sent`),
      (e: unknown) => void log.push(`${when}: ${e instanceof BusError ? e.code : String(e)}`),
    );
  kernel.on('bus:failed', () => void publish('inside'));
  void publish('before');
  kernel.debug.crashBus();
  await publish('after');
  expect(log).toEqual([
    'before: bus_unavailable',
    'inside: bus_unavailable',
    'after: bus_unavailable',
  ]);
});

it("a failed isolate's bus connection is closed before `isolate:failed` is reported", async () => {
  // Recorded where it's sent: where it arrives, another port's messages may overtake it.
  const sent = vi.spyOn(Worker.prototype, 'postMessage');
  const detached = (id: string): number =>
    sent.mock.calls.filter(([m]) => isHostToBus(m) && m.t === 'detach' && m.p.isolateId === id)
      .length;
  // Its render format is one no host speaks, so it fails at every start.
  const bootstrap = new URL('../__fixtures__/bogus-fmt-bootstrap.ts', import.meta.url).href;
  const kernel = setup(standInBus(), {
    isolateBootstrap: `${bootstrap}?worker_file&type=module`,
  });
  const atFailed: string[] = [];
  const failures = new Map<string, number>();
  kernel.on('isolate:failed', ({ id }) => {
    const n = (failures.get(id) ?? 0) + 1;
    failures.set(id, n);
    atFailed.push(`${id}: failure ${n}, ${detached(id)} closed`);
    if (n === 1) void kernel.restart(id);
  });
  kernel.spawn({ id: 'headless', src: '/never-imported.ts' });
  const surface = document.createElement('section');
  document.body.append(surface);
  kernel.spawn({ id: 'visual', src: '/never-imported.ts', surface });
  await until(() => atFailed.length === 4);
  surface.remove();
  expect(new Set(atFailed)).toEqual(
    new Set([
      'headless: failure 1, 1 closed',
      'headless: failure 2, 2 closed',
      'visual: failure 1, 1 closed',
      'visual: failure 2, 2 closed',
    ]),
  );
});

it('a kernel.subscribe callback that throws is logged each time, and gets the records after it', async () => {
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
  // Both throw on the first record of three, and the second one on the last too.
  const got: number[][] = [[], []];
  for (const [i, bad] of [[0], [0, 3]].entries())
    kernel.subscribe(count, (r) => {
      got[i]?.push(r.value);
      if (bad.includes(r.value)) throw bug;
    });
  // The stand-in delivers the same records again after a restart.
  const delivered = async (): Promise<void> => {
    await until(() => got.every((g) => g.includes(3)));
    expect(got.map((g) => g.splice(0))).toEqual([
      [0, 1, 2, 3],
      [0, 1, 2, 3],
    ]);
    expect(error.mock.calls.splice(0)).toEqual(
      [1, 2, 3].map(() => ['[isoloop] kernel.subscribe handler threw', bug]),
    );
  };
  await delivered();
  kernel.debug.crashBus();
  await delivered();
  expect(onPage).toEqual([]);
});
