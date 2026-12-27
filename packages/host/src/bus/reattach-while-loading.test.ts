// The bus restarts while an isolate is still loading: once started, the
// isolate is on the new bus, on the real runtime and bus worker.
import { afterEach, describe, expect, it, vi } from 'vitest';
import list, { count, kept, notes, report, saved } from '../__fixtures__/contracts';
import { createKernel, type Kernel } from '../index';

const worker = (path: string): string =>
  `${new URL(path, import.meta.url).href}?worker_file&type=module`;
const ALL = { publish: ['*'], subscribe: ['*'] };

const kernels: Kernel[] = [];
const gates: BroadcastChannel[] = [];
afterEach(async () => {
  for (const g of gates.splice(0)) g.close();
  await Promise.all(kernels.splice(0).map((k) => k.destroy()));
  // `saved.v1` lives in this origin's OPFS: start every test empty.
  const origin = await navigator.storage.getDirectory();
  await vi.waitUntil(() =>
    origin.removeEntry('isoloop', { recursive: true }).then(
      () => true,
      (e: unknown) => e instanceof DOMException && e.name === 'NotFoundError',
    ),
  );
});

const LONG = { timeout: 10_000 };

async function setup(supervisor: { maxRestarts?: number } = {}) {
  const kernel = createKernel({
    contracts: { url: new URL('../__fixtures__/contracts.ts', import.meta.url).href, list },
    workers: {
      isolateBootstrap: worker('../../../runtime/src/bootstrap.ts'),
      bus: worker('../../../bus/src/worker.ts'),
    },
    supervisor: { backoff: { initialMs: 50 }, ...supervisor },
  });
  kernels.push(kernel);
  let busReady = 0;
  kernel.on('bus:ready', () => busReady++);
  let busFailed = false;
  kernel.on('bus:failed', () => {
    busFailed = true;
  });
  const ready = new Set<string>();
  kernel.on('isolate:ready', (e) => ready.add(e.id));
  /** What each isolate last reported it got. */
  const latest = new Map<string, unknown>();
  kernel.subscribe(
    report,
    (r) => {
      latest.set(r.value.id, Reflect.get(r.value, 'got'));
    },
    { from: 'earliest' },
  );
  await vi.waitUntil(() => busReady === 1, LONG);

  /**
   * Spawns an isolate and returns once its module is loading. `go` lets it
   * start, and gives what came of its first publish: `published` or a code.
   */
  const load = async (id: string, o: { pool?: string; from?: string } = {}) => {
    latest.delete(id);
    ready.delete(id);
    const name = crypto.randomUUID();
    const gate = new BroadcastChannel(name);
    gates.push(gate);
    const said: unknown[] = [];
    gate.addEventListener('message', (e: MessageEvent<unknown>) => said.push(e.data));
    const src = new URL('../__fixtures__/gated-isolate.ts', import.meta.url);
    src.searchParams.set('gate', name);
    if (o.from !== undefined) src.searchParams.set('from', o.from);
    kernel.spawn({
      id,
      src: src.href,
      grants: ALL,
      ...(o.pool === undefined ? {} : { pool: o.pool }),
    });
    await vi.waitUntil(() => said.length === 1, LONG);
    return async (): Promise<unknown> => {
      gate.postMessage('go');
      await vi.waitUntil(() => ready.has(id) && said.length === 2, LONG);
      return said[1];
    };
  };
  const restartBus = async (): Promise<void> => {
    const n = busReady;
    kernel.debug.crashBus();
    await vi.waitUntil(() => busReady === n + 1, LONG);
  };
  /** Publishes one record per topic, which each isolate named must get once. */
  const reaches = async (...ids: string[]): Promise<void> => {
    await kernel.publish(count, 7);
    await kernel.publish(saved, 8);
    await kernel.publish(notes, 'n', { key: 'k' });
    for (const id of ids)
      // oxlint-disable-next-line no-await-in-loop -- one after the other reads best on a failure
      await vi.waitFor(() => {
        expect(latest.get(id)).toMatchObject({ count: [7], saved: [8], notes: ['n'] });
      }, LONG);
  };
  const failBus = async (): Promise<void> => {
    kernel.debug.crashBus();
    await vi.waitUntil(() => busFailed, LONG);
  };
  return { kernel, latest, load, restartBus, failBus, reaches };
}

type Setup = Awaited<ReturnType<typeof setup>>;

/** An instance of X that read and committed 1, 2, 3 and `a`, then stopped; 4 and `b` come after it. */
const earlier = async (s: Setup): Promise<void> => {
  await (
    await s.load('X', { from: 'earliest' })
  )();
  for (const v of [1, 2, 3]) {
    // oxlint-disable-next-line no-await-in-loop -- in order
    await s.kernel.publish(saved, v);
  }
  await s.kernel.publish(kept, 'a', { key: 'k' });
  await vi.waitFor(() => {
    expect(s.latest.get('X')).toMatchObject({ saved: [1, 2, 3], kept: ['a'], resets: [] });
  }, LONG);
  // A stop sends the commits still pending before it resolves. The bus writes
  // to disk in order, so once these publishes resolve, the commits are there too.
  await s.kernel.stop('X');
  await s.kernel.publish(saved, 4);
  await s.kernel.publish(kept, 'b', { key: 'other' });
};
/** Starts X, with a bus restart while it loads or without; what it then gets. */
const next = async (s: Setup, restart: boolean): Promise<unknown> => {
  const go = await s.load('X', { from: 'earliest' });
  if (restart) await s.restartBus();
  await go();
  // 4 and `b` are last on their topics, so all X was due before them has arrived.
  await vi.waitFor(() => {
    expect(s.latest.get('X')).toMatchObject({
      saved: expect.arrayContaining([4]) as unknown,
      kept: expect.arrayContaining(['b']) as unknown,
    });
  }, LONG);
  return s.latest.get('X');
};

describe('a bus restart while an isolate loads', () => {
  it('leaves it publishing, subscribed and watching on the new bus', async () => {
    const { load, restartBus, reaches } = await setup();
    const go = await load('X');
    await restartBus();
    await go();
    await reaches('X');
  }, 40_000);

  it('does so after two restarts too', async () => {
    const { load, restartBus, reaches } = await setup();
    const go = await load('X');
    await restartBus();
    await restartBus();
    await go();
    await reaches('X');
  }, 40_000);

  it('does so for the members of a pool, one running and one loading', async () => {
    const { load, restartBus, reaches } = await setup();
    const goA = await load('A', { pool: 'p' });
    await goA();
    const goB = await load('B', { pool: 'p' });
    await restartBus();
    await goB();
    await reaches('A', 'B');
  }, 40_000);

  it('rejects a publish when the bus fails for good meanwhile', async () => {
    const { load, failBus } = await setup({ maxRestarts: 0 });
    const go = await load('X');
    await failBus();
    expect(await go()).toBe('bus_unavailable');
  }, 40_000);
});

// A known limitation, in the guide's limits (docs/guide/bus.md): the bus takes
// the isolate's first connection for a reconnected one, so `from` doesn't
// count where the isolate id has a commit. These tests say what happens today,
// not what should: a fix changes them on purpose.
describe('known limitation: `earliest` after a bus restart while an isolate loads', () => {
  const ALL_OF_IT = { saved: [1, 2, 3, 4], kept: ['a', 'b'], resets: [] };
  const AFTER_THE_COMMIT = { saved: [4], kept: ['b'], resets: ['count'] };

  it.each([
    [false, ALL_OF_IT],
    [true, AFTER_THE_COMMIT],
  ])(
    'for an isolate started again (bus restart: %s)',
    async (restart, expected) => {
      const s = await setup();
      await earlier(s);
      expect(await next(s, restart)).toMatchObject(expected);
    },
    40_000,
  );

  it.each([
    [false, ALL_OF_IT],
    [true, AFTER_THE_COMMIT],
  ])(
    'for the first start of a new kernel on the same files, as after a page reload (bus restart: %s)',
    async (restart, expected) => {
      const before = await setup();
      await earlier(before);
      await before.kernel.destroy();
      expect(await next(await setup(), restart)).toMatchObject(expected);
    },
    40_000,
  );
});
