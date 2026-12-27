// The bus restarts while an isolate is still loading: once started, the
// isolate is on the new bus, on the real runtime and bus worker.
import { DEFAULT_COMMIT_INTERVAL_MS } from '@isoloop/protocol';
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
  // Let the timer send the commits and the bus take them: a stop doesn't wait
  // for commits already on their way. The bus writes to disk in order, so once
  // the publishes below resolve, the commits are there too.
  await new Promise((done) => setTimeout(done, 5 * DEFAULT_COMMIT_INTERVAL_MS));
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

// The bus takes the isolate's first connection for a reconnected one, but its
// subscriptions are new: they start at their `from`, not after what an earlier
// instance with the same id committed. Memory topics still send a reset.
describe('a new subscription after a bus restart while an isolate loads', () => {
  const ALL_OF_IT = { saved: [1, 2, 3, 4], kept: ['a', 'b'] };

  it.each([
    [false, []],
    [true, ['count']],
  ])(
    'from earliest gets everything, in an isolate started again (bus restart: %s)',
    async (restart, resets) => {
      const s = await setup();
      await earlier(s);
      expect(await next(s, restart)).toMatchObject({ ...ALL_OF_IT, resets });
    },
    40_000,
  );

  // Its `start` runs once it's on the new bus, so nothing of it was sent before.
  it('from latest gets only what comes after it subscribed', async () => {
    const s = await setup();
    await earlier(s);
    const go = await s.load('X', { from: 'latest' });
    await s.restartBus();
    await go();
    await s.kernel.publish(saved, 5);
    await vi.waitFor(() => {
      expect(s.latest.get('X')).toMatchObject({ saved: [5] });
    }, LONG);
  }, 40_000);

  // Its first connection is the one to the new bus, so nothing was lost to it.
  it('from earliest gets everything with no reset, in an isolate spawned while the bus is down', async () => {
    const s = await setup();
    await earlier(s);
    const down = new Promise<void>((done) => {
      s.kernel.on('bus:crash', () => done());
    });
    let up = false;
    s.kernel.on('bus:ready', () => {
      up = true;
    });
    s.kernel.debug.crashBus();
    await down;
    const loading = s.load('X', { from: 'earliest' });
    expect(up).toBe(false);
    const go = await loading;
    await go();
    await vi.waitFor(() => {
      expect(s.latest.get('X')).toMatchObject({ ...ALL_OF_IT, resets: [] });
    }, LONG);
  }, 40_000);

  it.each([
    [false, []],
    [true, ['count']],
  ])(
    'from earliest gets everything, on the first start of a new kernel on the same files, as after a page reload (bus restart: %s)',
    async (restart, resets) => {
      const before = await setup();
      await earlier(before);
      await before.kernel.destroy();
      expect(await next(await setup(), restart)).toMatchObject({ ...ALL_OF_IT, resets });
    },
    40_000,
  );
});
