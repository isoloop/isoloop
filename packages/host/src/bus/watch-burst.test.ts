// The burst rule on ports that only watch (ADR 0023, point 22): a burst that
// starts after a quiet spell gets one view per settled `onView`, and isn't
// held to one view per commit interval (#601).
import { afterEach, describe, expect, it, vi } from 'vitest';
import list, { notes, report } from '../__fixtures__/contracts';
import { createKernel, type Kernel } from '../index';

const worker = (path: string): string =>
  `${new URL(path, import.meta.url).href}?worker_file&type=module`;
const src = new URL('../__fixtures__/watch-pace.ts', import.meta.url).href;
/** `KernelConfig.bus.commitIntervalMs`, the default. */
const INTERVAL = 100;
const N = 300;

const kernels: Kernel[] = [];
afterEach(async () => {
  await Promise.all(kernels.splice(0).map((k) => k.destroy()));
});

function setup(): Kernel {
  const kernel = createKernel({
    contracts: { url: new URL('../__fixtures__/contracts.ts', import.meta.url).href, list },
    workers: {
      isolateBootstrap: worker('../../../runtime/src/bootstrap.ts'),
      bus: worker('../../../bus/src/worker.ts'),
    },
  });
  kernels.push(kernel);
  return kernel;
}

/** What one watch has had so far. */
type Watched = { views: number; last: unknown };

/**
 * A first record, a quiet spell of a few intervals, then `N` records on key
 * `k`, a macrotask apart. Returns the views the burst got and how long it
 * took to publish.
 */
async function burst(kernel: Kernel, w: Watched): Promise<{ views: number; ms: number }> {
  await kernel.publish(notes, '0', { key: 'k' });
  await vi.waitUntil(() => w.last === '0', { timeout: 5000 });
  await new Promise((r) => setTimeout(r, 5 * INTERVAL));
  const before = w.views;
  const t0 = performance.now();
  for (let i = 1; i <= N; i++) {
    // oxlint-disable-next-line no-await-in-loop -- records one at a time, spaced, by design
    await kernel.publish(notes, String(i), { key: 'k' });
    // oxlint-disable-next-line no-await-in-loop -- the spacing between records is the point
    await new Promise((r) => setTimeout(r, 1));
  }
  const ms = performance.now() - t0;
  await vi.waitUntil(() => w.last === String(N), { timeout: 5000 });
  return { views: w.views - before, ms };
}

/**
 * Held to one view per interval, a burst gets about `ms / INTERVAL` views.
 * An `onView` that returns at once gets far more; three per interval leaves
 * room for a slow runner.
 */
const floor = (ms: number): number => (3 * ms) / INTERVAL;

describe('the burst rule on a port that only watches', () => {
  it("kernel.watch: a burst after a quiet spell isn't held to one view per interval", async () => {
    const kernel = setup();
    const w: Watched = { views: 0, last: undefined };
    kernel.watch(
      notes,
      (view) => {
        w.views++;
        w.last = view.get('k');
      },
      { keys: ['k'] },
    );
    const { views, ms } = await burst(kernel, w);
    expect(views, `${views} views in ${ms.toFixed(0)} ms`).toBeGreaterThan(floor(ms));
  });

  it("ctx.bus.watch in its own worker: a burst after a quiet spell isn't held to one view per interval", async () => {
    const kernel = setup();
    const w: Watched = { views: 0, last: undefined };
    kernel.subscribe(report, (r) => {
      const v = r.value;
      w.views = v.seen;
      w.last = v.last;
    });
    kernel.spawn({ id: 'w', src, grants: { publish: ['*'], subscribe: ['*'] } });
    const { views, ms } = await burst(kernel, w);
    expect(views, `${views} views in ${ms.toFixed(0)} ms`).toBeGreaterThan(floor(ms));
  });
});
