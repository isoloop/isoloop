// The kernel and its bus worker at the edges: a bus that fails to start inside
// `createKernel`, a bus restart still due at `destroy()`, and the event for a
// record that a seed left out.
import { afterEach, describe, expect, it, vi } from 'vitest';
import list, { told } from '../__fixtures__/respond-contracts';
import seedList, { follower, source } from '../__fixtures__/recovery-seed-contracts';
import { createKernel, type Kernel, type KernelConfig } from '../index';

const url = (path: string): string => new URL(path, import.meta.url).href;
const worker = (path: string): string => `${url(path)}?worker_file&type=module`;

const kernels: Kernel[] = [];
afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(kernels.splice(0).map((k) => k.destroy()));
  vi.unstubAllGlobals();
});

const LONG = { timeout: 10_000 };
const BACKOFF_MS = 50;

function start(
  contracts: NonNullable<KernelConfig['contracts']> = {
    url: url('../__fixtures__/respond-contracts.ts'),
    list,
  },
): Kernel {
  const kernel = createKernel({
    contracts,
    workers: {
      isolateBootstrap: worker('../../../runtime/src/bootstrap.ts'),
      bus: worker('../../../bus/src/worker.ts'),
    },
    supervisor: { backoff: { initialMs: BACKOFF_MS } },
  });
  kernels.push(kernel);
  return kernel;
}

/** Counts the bus workers the page makes; the first `failing` of them throw. */
function busWorkers(failing = 0): { readonly made: number } {
  const count = { made: 0 };
  vi.stubGlobal(
    'Worker',
    class extends Worker {
      constructor(src: string | URL, o?: WorkerOptions) {
        if (o?.name === 'isoloop-bus' && ++count.made <= failing) throw new Error('no bus worker');
        super(src, o);
      }
    },
  );
  return count;
}

describe('a bus worker that fails to start inside createKernel', () => {
  it('createKernel returns, and the second bus gets what was published at once', async () => {
    const buses = busWorkers(1);
    const kernel = start();
    expect(buses.made).toBe(1);
    const ready: unknown[] = [];
    kernel.on('bus:ready', (e) => ready.push(e));
    const got: number[] = [];
    kernel.subscribe(told, (r) => got.push(r.value), { from: 'earliest' });
    await kernel.publish(told, 1);
    await vi.waitUntil(() => got.length > 0, LONG);
    expect(got).toEqual([1]);
    expect(buses.made).toBe(2);
    // No bus was ready before it.
    expect(ready).toEqual([{ first: true }]);
    // Too early for `kernel.on`, but the inspection feed has it.
    const crashes = kernel
      .inspect()
      .snapshot()
      .events.filter((e) => e.event === 'bus:crash');
    expect(crashes.map((e) => e.data)).toEqual([
      { reason: 'spawn_failed', message: 'no bus worker' },
    ]);
  }, 40_000);
});

describe('kernel.destroy() while a bus restart is due', () => {
  it.each([
    ['no bus worker starts after it', true, 1],
    // The same wait without `destroy()`, so that the one above is long enough.
    ['without it, one does', false, 2],
  ])(
    '%s',
    async (_name, destroy, want) => {
      const buses = busWorkers();
      const kernel = start();
      await vi.waitUntil(() => kernel.inspect().snapshot().bus.state === 'running', LONG);
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      kernel.debug.crashBus();
      if (destroy) await kernel.destroy();
      vi.advanceTimersByTime(BACKOFF_MS * 100);
      expect(buses.made).toBe(want);
    },
    40_000,
  );
});

describe('bus:seed_rejected', () => {
  it('names both topics, the record and why it was left out', async () => {
    const kernel = start({
      url: url('../__fixtures__/recovery-seed-contracts.ts'),
      list: seedList,
    });
    const rejected: unknown[] = [];
    kernel.on('bus:seed_rejected', (e) => rejected.push(e));
    const copied: string[] = [];
    kernel.subscribe(follower, (r) => copied.push(r.value), { from: 'earliest' });
    for (const v of ['first', 'refused', 'throws', 'promise', 'last'])
      // oxlint-disable-next-line no-await-in-loop -- in order
      await kernel.publish(source, v);
    await vi.waitUntil(() => copied.includes('last'), LONG);
    expect(copied).toEqual(['first', 'last']);
    const at = { topic: follower.name, from: source.name };
    expect(rejected).toEqual([
      {
        ...at,
        offset: 1,
        code: 'invalid',
        issues: [{ message: 'not this one', path: ['deep', 1] }],
      },
      {
        ...at,
        offset: 2,
        code: 'invalid',
        issues: [{ message: 'map threw: Error: no map', path: [] }],
      },
      {
        ...at,
        offset: 3,
        code: 'seed_async',
        issues: [{ message: 'map returned a promise', path: [] }],
      },
    ]);
  }, 40_000);
});
