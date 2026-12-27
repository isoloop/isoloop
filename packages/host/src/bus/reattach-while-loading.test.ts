// The bus restarts while an isolate is still loading: once started, the
// isolate is on the new bus, on the real runtime and bus worker.
import { afterEach, describe, expect, it, vi } from 'vitest';
import list, { count, notes, report, saved } from '../__fixtures__/contracts';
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

async function setup() {
  const kernel = createKernel({
    contracts: { url: new URL('../__fixtures__/contracts.ts', import.meta.url).href, list },
    workers: {
      isolateBootstrap: worker('../../../runtime/src/bootstrap.ts'),
      bus: worker('../../../bus/src/worker.ts'),
    },
    supervisor: { backoff: { initialMs: 50 } },
  });
  kernels.push(kernel);
  let busReady = 0;
  kernel.on('bus:ready', () => busReady++);
  const ready: string[] = [];
  kernel.on('isolate:ready', (e) => ready.push(e.id));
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

  /** Spawns an isolate and returns once its module is loading; `go` lets it start. */
  const load = async (id: string, pool?: string) => {
    const name = crypto.randomUUID();
    const gate = new BroadcastChannel(name);
    gates.push(gate);
    let loading = false;
    gate.addEventListener('message', () => {
      loading = true;
    });
    const src = new URL('../__fixtures__/gated-isolate.ts', import.meta.url);
    src.searchParams.set('gate', name);
    kernel.spawn({ id, src: src.href, grants: ALL, ...(pool === undefined ? {} : { pool }) });
    await vi.waitUntil(() => loading, LONG);
    return async () => {
      gate.postMessage('go');
      await vi.waitUntil(() => ready.includes(id), LONG);
      // Its first report: it's subscribed, as that went out before.
      await vi.waitUntil(() => latest.has(id), LONG);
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
        expect(latest.get(id)).toEqual({ count: [7], saved: [8], notes: ['n'] });
      }, LONG);
  };
  return { load, restartBus, reaches };
}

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
    const goA = await load('A', 'p');
    await goA();
    const goB = await load('B', 'p');
    await restartBus();
    await goB();
    await reaches('A', 'B');
  }, 40_000);
});
