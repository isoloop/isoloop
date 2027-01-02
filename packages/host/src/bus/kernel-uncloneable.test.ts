// Host calls whose value can't be copied to the bus worker (#738): only the
// call that carries it rejects, and nothing queued or held behind it is lost.
// Then the same for what an isolate is started with, and for the bus's own settings.
import { afterEach, describe, expect, it, vi } from 'vitest';
import list, { page, told, type Page } from '../__fixtures__/respond-contracts';
import baseList, { count, report, type Report } from '../__fixtures__/contracts';
import {
  BusError,
  createKernel,
  type Kernel,
  type IsolateManifest,
  type KernelConfig,
} from '../index';

const worker = (path: string): string =>
  `${new URL(path, import.meta.url).href}?worker_file&type=module`;
const workers: KernelConfig['workers'] = {
  isolateBootstrap: worker('../__fixtures__/bus-bootstrap.ts'),
  bus: worker('../../../bus/src/worker.ts'),
};
const url = (path: string): string => new URL(path, import.meta.url).href;

const kernels: Kernel[] = [];
afterEach(async () => {
  await Promise.all(kernels.splice(0).map((k) => k.destroy()));
});

function setup(contracts: NonNullable<KernelConfig['contracts']>): Kernel {
  const kernel = createKernel({ contracts, workers, supervisor: { backoff: { initialMs: 50 } } });
  kernels.push(kernel);
  return kernel;
}
const respondKernel = (): Kernel =>
  setup({ url: url('../__fixtures__/respond-contracts.ts'), list });

/** A value structured clone refuses, passed where the topic's own type is asked for. */
const uncloneable: any = { n: -1, f() {} };
/** Any throw while copying counts, not only a `DataCloneError`. */
const throwing: any = {
  get n(): number {
    throw new RangeError('no copy');
  },
};

/** Throws a value `String()` throws on. */
const textless: any = {
  get n(): number {
    throw Object.create(null);
  },
};

/** What a call ended with: `'ok'`, a `BusError`'s code, or whatever else it rejected with. */
const ending = (p: Promise<unknown>): Promise<unknown> =>
  p.then(
    () => 'ok',
    (e: unknown) => (e instanceof BusError ? e.code : e),
  );

const answer = (v: Page): { n: number; by: string } => ({ n: v.n, by: 'host' });

describe("a host value that can't be copied to the bus worker", () => {
  it.each([
    ['a function in the value', uncloneable],
    ['a getter that throws', throwing],
    ['a getter that throws something with no text', textless],
  ])('%s: publish and request reject with not_encodable', async (_name, bad) => {
    const kernel = respondKernel();
    kernel.respond(page, answer);
    expect(await kernel.request(page, { n: 1 })).toEqual({ n: 1, by: 'host' });
    const calls = [
      kernel.publish(told, bad),
      kernel.publish(told, 1),
      kernel.request(page, bad),
      kernel.request(page, { n: 2 }),
    ];
    expect(await Promise.all(calls.map(ending))).toEqual([
      'not_encodable',
      'ok',
      'not_encodable',
      'ok',
    ]);
  });

  it('after one was published, a bus restart finishes and reattaches running isolates', async () => {
    const kernel = setup({ url: url('../__fixtures__/contracts.ts'), list: baseList });
    const reports: Report[] = [];
    kernel.subscribe(report, (r) => reports.push(r.value), { from: 'earliest' });
    const restarts: unknown[] = [];
    kernel.on('bus:restart', (e) => restarts.push(e));
    kernel.spawn({
      id: 'X',
      src: url('../__fixtures__/throws.ts'), // never imported by the test bootstrap
      grants: { publish: ['*'], subscribe: ['*'] },
      config: { topics: ['count.v1'] },
    });
    await vi.waitUntil(() => reports.length > 0, { timeout: 5000 });
    const code = await ending(kernel.publish(count, uncloneable));

    kernel.debug.crashBus();
    await vi.waitUntil(() => reports.at(-1)?.ports === 2, { timeout: 5000 });
    expect(restarts).toEqual([{ restarts: 1 }]);
    expect(code).toBe('not_encodable');
  });

  it('made while the bus restarts, only it rejects: what is queued behind it is sent', async () => {
    const kernel = respondKernel();
    await kernel.publish(told, 0);
    const restarts: unknown[] = [];
    kernel.on('bus:restart', (e) => restarts.push(e));
    const got: number[] = [];
    kernel.subscribe(told, (r) => got.push(r.value), { from: 'earliest' });

    kernel.debug.crashBus();
    const calls = [
      kernel.publish(told, uncloneable),
      kernel.publish(told, 1),
      kernel.publish(told, textless),
      kernel.publish(told, 2),
    ];
    expect(await Promise.all(calls.map(ending))).toEqual([
      'not_encodable',
      'ok',
      'not_encodable',
      'ok',
    ]);
    expect(restarts).toEqual([{ restarts: 1 }]);
    await vi.waitUntil(() => got.includes(2));
    expect(got.filter((n) => n > 0)).toEqual([1, 2]);
  });

  it('a value changed after it was sent, so that it no longer copies, rejects at the re-send', async () => {
    const kernel = respondKernel();
    const value: { n: number; f?: () => void } = { n: 1 };
    // It may answer the topic, so the request goes out, but it never does.
    kernel.spawn({
      id: 'silent',
      src: url('../__fixtures__/throws.ts'),
      grants: { publish: [], subscribe: ['respond.page.v1'] },
      config: { topics: [] },
    });
    // Sent to the first bus, then sent again to the next one.
    const pending = kernel.request(page, value, { timeoutMs: 10_000 });
    const behind = kernel.publish(told, 1);
    value.f = () => {};
    kernel.debug.crashBus();
    expect(await ending(pending)).toBe('not_encodable');
    expect(await ending(behind)).toBe('ok');
  });

  it('whose getter ends the bus and then throws: it rejects, and the restart finishes', async () => {
    const kernel = respondKernel();
    await kernel.publish(told, 0);
    const restarts: unknown[] = [];
    kernel.on('bus:restart', (e) => restarts.push(e));
    let ended = false;
    const value: any = {
      get n(): number {
        if (!ended) kernel.debug.crashBus();
        ended = true;
        throw new Error('no copy');
      },
    };
    const calls = [kernel.publish(told, value), kernel.publish(told, 1)];
    expect(await Promise.all(calls.map(ending))).toEqual(['not_encodable', 'ok']);
    expect(restarts).toEqual([{ restarts: 1 }]);
  });

  it("held for a responder's subscribe, only it rejects: the request behind it is answered", async () => {
    const kernel = respondKernel();
    kernel.respond(page, answer);
    const bad = [uncloneable, textless].map((v) =>
      ending(kernel.request(page, v, { timeoutMs: 3000 })),
    );
    const good = kernel.request(page, { n: 2 }, { timeoutMs: 3000 });
    expect(await Promise.all(bad)).toEqual(['not_encodable', 'not_encodable']);
    expect(await good).toEqual({ n: 2, by: 'host' });
  });

  it('held when off() is called, only it rejects: off() returns and the rest are sent', async () => {
    const kernel = respondKernel();
    await kernel.publish(told, 0);
    const got: number[] = [];
    kernel.subscribe(page, (r) => got.push(r.value.n), { from: 'earliest' });
    const off = kernel.respond(page, answer);
    const bad = kernel.request(page, uncloneable, { timeoutMs: 1000 });
    const good = kernel.request(page, { n: 2 }, { timeoutMs: 1000 });
    off();
    expect(await ending(bad)).toBe('not_encodable');
    await vi.waitUntil(() => got.includes(2));
    expect(await ending(good)).toBe('timeout');
  });
});

/** The workers started after this call, by name, and those of them not ended yet. */
const watchWorkers = () => {
  const ended = vi.spyOn(Worker.prototype, 'terminate');
  const started: { name: string; worker: Worker }[] = [];
  const Real = Worker;
  vi.stubGlobal(
    'Worker',
    class extends Real {
      constructor(script: string | URL, o?: WorkerOptions) {
        super(script, o);
        started.push({ name: o?.name ?? '', worker: this });
      }
    },
  );
  return {
    started: (name: string) => started.filter((w) => w.name === name).length,
    up: () => started.filter((w) => !ended.mock.contexts.includes(w.worker)).map((w) => w.name),
  };
};

/** `manifest` with the fields of `own`, its getters as getters. */
const withGetters = (manifest: IsolateManifest, own: Partial<IsolateManifest>): IsolateManifest => {
  Object.defineProperties(manifest, Object.getOwnPropertyDescriptors(own));
  return manifest;
};

describe("an isolate's `grants` or `config` that can't be copied to a worker", () => {
  const src = url('../__fixtures__/throws.ts'); // never imported by the test bootstrap
  const grants = { publish: ['*'], subscribe: ['*'] };
  const bad = { ...grants, f() {} };
  const base = { url: url('../__fixtures__/contracts.ts'), list: baseList };
  const DATA_CLONE: unknown = expect.objectContaining({ name: 'DataCloneError' });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it.each(['running', 'down'])(
    '`grants` with the bus %s: `spawn` throws, and the id is free',
    async (bus) => {
      const kernel = setup(base);
      // Answered, so the bus worker runs.
      await kernel.publish(count, 0);
      if (bus === 'down') kernel.debug.crashBus();
      const surface = document.createElement('div');
      expect(() => {
        kernel.spawn({ id: 'X', src, surface, grants: bad });
      }).toThrow(DATA_CLONE);
      expect(kernel.isolates()).toEqual([]);
      expect(kernel.debug.workers().live).toBe(0);
      expect(surface.childElementCount).toBe(0);
      kernel.spawn({ id: 'X', src, grants, config: { topics: [] } });
      await vi.waitUntil(() => kernel.isolates()[0]?.state === 'running', { timeout: 5000 });
    },
  );

  it.each([undefined, 'p'])(
    '`config`, in pool %s: it fails past the restart limit, and each try ends its worker',
    async (pool) => {
      const workersNow = watchWorkers();
      const kernel = createKernel({
        contracts: base,
        workers,
        supervisor: { maxRestarts: 1, backoff: { initialMs: 1 } },
      });
      kernels.push(kernel);
      const failed: string[] = [];
      kernel.on('isolate:failed', (e) => failed.push(e.reason));
      kernel.spawn({
        id: 'X',
        src,
        config: { onDone() {} },
        ...(pool === undefined ? {} : { pool }),
      });
      await vi.waitUntil(() => failed.length === 1, { timeout: 5000 });
      expect(failed).toEqual(['spawn_failed']);
      expect(workersNow.started(pool === undefined ? 'X' : 'pool:p')).toBe(2);
      expect(workersNow.up()).toEqual(['isoloop-bus']);
      expect(kernel.debug.workers()).toEqual({ live: 0, pools: {} });
      await kernel.destroy();
      expect(workersNow.up()).toEqual([]);
    },
  );

  it('`config` in a pool with others: they keep running in their worker', async () => {
    // The real runtime: it's told to drop a member it never had.
    const kernel = createKernel({
      workers: { isolateBootstrap: worker('../../../runtime/src/bootstrap.ts') },
    });
    kernels.push(kernel);
    kernel.spawn({ id: 'A', src: url('../__fixtures__/counter.ts'), pool: 'p' });
    await vi.waitUntil(() => kernel.isolates()[0]?.state === 'running', { timeout: 5000 });
    kernel.spawn({ id: 'X', src, pool: 'p', config: { onDone() {} } });
    expect(kernel.debug.workers()).toEqual({ live: 1, pools: { p: ['A'] } });
    await kernel.stop('X');
    await new Promise((r) => setTimeout(r, 100));
    expect(kernel.isolates()).toMatchObject([{ id: 'A', state: 'running', restarts: 0 }]);
  });

  /** `A`, `B` and a host subscription made after them, all on a first bus. */
  const reconnecting = async (own: Partial<IsolateManifest>, arm: (kernel: Kernel) => void) => {
    const kernel = setup(base);
    const reports = new Map<string, Report>();
    kernel.subscribe(report, (r) => void reports.set(r.value.id, r.value), { from: 'earliest' });
    const config = { topics: ['count.v1'] };
    const manifest = { id: 'A', src, config, grants };
    kernel.spawn(withGetters(manifest, own));
    kernel.spawn({ id: 'B', src, config, grants });
    const got: number[] = [];
    kernel.subscribe(count, (r) => got.push(r.value));
    const last = (id: string) => reports.get(id);
    await vi.waitUntil(() => last('A') && last('B'), { timeout: 5000 });
    arm(kernel);
    let restarts = 0;
    kernel.on('bus:restart', () => restarts++);
    kernel.debug.crashBus();
    await vi.waitUntil(() => last('B')?.ports === 2, { timeout: 5000 });
    await kernel.publish(count, 7);
    await vi.waitUntil(() => got.includes(7) && (last('B')?.seen ?? 0) > 0, { timeout: 5000 });
    expect(restarts).toBe(1);
    return { kernel, last };
  };

  it('`grants` changed later so that they no longer copy: a bus restart reconnects the others', async () => {
    const own = { ...grants };
    const { kernel } = await reconnecting({ grants: own }, () => {
      Object.assign(own, { f() {} });
    });
    await vi.waitUntil(() => kernel.isolates()[0]?.state === 'failed', { timeout: 5000 });
  });

  it.each([
    { field: 'grants', end: 'failed' },
    { field: 'pool', end: 'failed' },
    // Read only when the bus restarts, so its next worker starts.
    { field: 'bus', end: 'running' },
  ] as const)(
    'a `$field` getter that throws as the bus restarts: its isolate crashes and ends $end, and the others reconnect',
    async ({ field, end }) => {
      let armed = false;
      const values = { grants, bus: undefined, pool: undefined };
      const own = {
        get [field]() {
          if (armed) throw new Error('a getter of the page');
          return values[field];
        },
      };
      const crashes: unknown[] = [];
      // From the events: `kernel.isolates()` reads the manifest too.
      let state = '';
      await reconnecting(own, (k) => {
        k.on('isolate:crash', (e) => crashes.push(e));
        k.on('isolate:state', (e) => {
          if (e.id === 'A') state = e.state;
        });
        armed = true;
      });
      await vi.waitUntil(() => state === end, { timeout: 5000 });
      expect(crashes[0]).toMatchObject({
        id: 'A',
        reason: 'error',
        message: 'a getter of the page',
      });
    },
  );

  it.each(['grants', 'bus', 'pool'] as const)(
    'a `%s` getter that restarts its isolate as the bus restarts: it restarts, and the others reconnect (#872)',
    async (field) => {
      let armed: Kernel | undefined;
      const values = { grants, bus: {}, pool: undefined };
      const own = {
        get [field]() {
          const kernel = armed;
          armed = undefined;
          void kernel?.restart('A');
          return values[field];
        },
      };
      const { kernel, last } = await reconnecting(own, (k) => {
        armed = k;
      });
      // A new instance, on its first port, which the new bus serves.
      await vi.waitUntil(() => last('A')?.ports === 1 && (last('A')?.seen ?? 0) > 0, {
        timeout: 5000,
      });
      expect(kernel.isolates()[0]).toMatchObject({ id: 'A', state: 'running' });
    },
  );
});

it.each([{ note: () => {} }, { windowMs: -5 }])(
  '`bus.delivery` changed after `createKernel` to %o: the next bus gets what was checked',
  async (change) => {
    const delivery = { windowMs: 3 };
    const posts = vi.spyOn(Worker.prototype, 'postMessage');
    const kernel = createKernel({
      contracts: { url: url('../__fixtures__/respond-contracts.ts'), list },
      workers,
      bus: { delivery },
      supervisor: { backoff: { initialMs: 1 } },
    });
    kernels.push(kernel);
    await kernel.publish(told, 1);
    Object.assign(delivery, change);
    kernel.debug.crashBus();
    expect(await ending(kernel.publish(told, 2))).toBe('ok');
    const boots = posts.mock.calls
      .map(([m]): unknown => m)
      .filter((m) => typeof m === 'object' && m !== null && Reflect.get(m, 't') === 'boot');
    posts.mockRestore();
    expect(boots).toMatchObject([
      { p: { delivery: { windowMs: 3 } } },
      { p: { delivery: { windowMs: 3 } } },
    ]);
    expect(boots).toHaveLength(2);
  },
);
