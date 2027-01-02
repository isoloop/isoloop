// A pool's hub after more than one restart: of the bus, of the pool's worker, or
// of both in turn. It carries the members' watches (ADR 0023, point 35), so with
// a dead connection they'd stop with no error. The pool never sleeps here.
import { afterEach, expect, it, vi } from 'vitest';
import list, { items, report } from '../__fixtures__/contracts';
import { createKernel, type Kernel } from '../index';

const url = (path: string): string => new URL(path, import.meta.url).href;
const worker = (path: string): string => `${url(path)}?worker_file&type=module`;

const kernels: Kernel[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(kernels.splice(0).map((k) => k.destroy()));
});

const bus = (k: Kernel): void => k.debug.crashBus();
const pools = (k: Kernel): void => {
  void k.restart('A');
  void k.restart('B');
};

it.each([
  ['the bus twice', [bus, bus]],
  ["each pool's worker twice", [pools, pools]],
  ["the bus, each pool's worker, the bus", [bus, pools, bus]],
] as const)("a member's watch gets new values after each restart: %s", async (_name, restarts) => {
  // Calls through: it only counts the hub ports the pools' workers are given.
  const post = vi.spyOn(Worker.prototype, 'postMessage');
  const hubs = () =>
    post.mock.calls.filter(
      ([m]: unknown[]) => typeof m === 'object' && m !== null && Reflect.get(m, 't') === 'hub',
    ).length;
  const kernel = createKernel({
    contracts: { url: url('../__fixtures__/contracts.ts'), list },
    workers: {
      isolateBootstrap: worker('../../../runtime/src/bootstrap.ts'),
      bus: worker('../../../bus/src/worker.ts'),
    },
    supervisor: { backoff: { initialMs: 50 } },
  });
  kernels.push(kernel);
  /** Each member's last view: pairs of key and value. */
  const views: Record<string, unknown> = {};
  kernel.subscribe(report, (r) => void (views[r.value.id] = Reflect.get(r.value, 'entries')), {
    from: 'earliest',
  });
  for (const id of ['A', 'B'])
    kernel.spawn({
      id,
      src: url('../__fixtures__/pool-watcher.ts'),
      grants: { publish: ['*'], subscribe: ['*'] },
      pool: `pool of ${id}`,
    });
  const gets = async (n: number): Promise<void> => {
    await kernel.publish(items, { n }, { key: 'k' });
    await vi.waitFor(() => expect(views).toEqual({ A: [['k', n]], B: [['k', n]] }), {
      timeout: 8000,
    });
    // Without one, a new worker's member would watch on its own connection.
    expect(hubs()).toBe(2 * n);
  };
  await gets(1);
  for (const [i, restart] of restarts.entries()) {
    restart(kernel);
    // oxlint-disable-next-line no-await-in-loop -- one restart after the other
    await gets(i + 2);
  }
});
