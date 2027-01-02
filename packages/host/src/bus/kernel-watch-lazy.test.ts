// kernel.watch loads its code on the first call (ADR 0023, point 47).
import { afterEach, describe, expect, it, vi } from 'vitest';
import list, { count } from '../__fixtures__/contracts';
import { createKernel, type Kernel } from '../index';
import { DEFAULT_SUPERVISOR_CONFIG } from '../supervisor/machine';
import { createBusController } from './controller';
import type { BusController } from './controller-types';

const worker = (path: string): string =>
  `${new URL(path, import.meta.url).href}?worker_file&type=module`;

const noop = (): void => {};
const kernels: Kernel[] = [];
const controllers: BusController[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const c of controllers.splice(0)) c.destroy();
  await Promise.all(kernels.splice(0).map((k) => k.destroy()));
  const origin = await navigator.storage.getDirectory();
  await vi.waitUntil(() =>
    origin.removeEntry('isoloop', { recursive: true }).then(
      () => true,
      (e: unknown) => e instanceof DOMException && e.name === 'NotFoundError',
    ),
  );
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

describe('kernel.watch loads its code on first use', () => {
  it('serves watches made before the code arrived, and drops one unwatched before', async () => {
    const kernel = setup();
    await kernel.publish(count, 7, { key: 'a' });
    const kept: unknown[] = [];
    const dropped: unknown[] = [];
    // Both return at once, before the chunk could have loaded.
    kernel.watch(count, (v) => void kept.push([...v]));
    const off = kernel.watch(count, (v) => void dropped.push([...v]));
    off();
    await vi.waitUntil(() => kept.length > 0, { timeout: 3000 });
    expect(kept.at(-1)).toEqual([['a', 7]]);
    await new Promise((r) => setTimeout(r, 100));
    expect(dropped).toEqual([]);
  });

  it('reports a failed import, keeps the watch queued, and the next watch retries and serves both', async () => {
    let fail = true;
    const c = createBusController({
      workerUrl: worker('../../../bus/src/worker.ts'),
      contracts: { url: new URL('../__fixtures__/contracts.ts', import.meta.url).href, list },
      heartbeatMs: 1000,
      supervisor: DEFAULT_SUPERVISOR_CONFIG,
      dev: false,
      events: {
        ready: noop,
        recovered: noop,
        degraded: noop,
        crash: noop,
        restart: noop,
        failed: noop,
        metrics: noop,
        reattach: noop,
        wake: noop,
        seed: noop,
        orphaned: noop,
      },
      importWatches: () =>
        fail
          ? Promise.reject(new Error('chunk 404'))
          : // oxlint-disable-next-line no-restricted-imports -- the retry loads the real module, as the kernel does
            import('@isoloop/protocol/watches'),
    });
    controllers.push(c);
    const error = vi.spyOn(console, 'error').mockImplementation(noop);
    const first: unknown[] = [];
    const second: unknown[] = [];
    c.watch('count.v1', (v) => void first.push([...v]));
    await vi.waitUntil(() => error.mock.calls.length > 0, { timeout: 3000 });
    expect(String(error.mock.calls[0]?.[0])).toContain('kernel.watch');
    expect(first).toEqual([]);
    fail = false;
    c.watch('count.v1', (v) => void second.push([...v]));
    await vi.waitUntil(() => first.length > 0 && second.length > 0, { timeout: 3000 });
    expect(first.at(-1)).toEqual([]);
    expect(second.at(-1)).toEqual([]);
  });

  it.each([
    ['fails to load', "throw new Error('no contracts today');"],
    ['is no contracts list', 'export default 7;'],
  ])(
    'a watch made while the contracts load is reported when the module %s (#893)',
    async (_how, end) => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => {});
      const code = `await new Promise((r) => setTimeout(r, 500)); ${end}`;
      const kernel = createKernel({
        contracts: {
          url: URL.createObjectURL(new Blob([code], { type: 'text/javascript' })),
          list,
        },
        workers: {
          isolateBootstrap: worker('../../../runtime/src/bootstrap.ts'),
          bus: worker('../../../bus/src/worker.ts'),
        },
      });
      kernels.push(kernel);
      const failures: string[] = [];
      kernel.on('bus:failed', (e) => failures.push(e.message));
      const views: unknown[] = [];
      kernel.watch(count, (v) => void views.push([...v]));
      await vi.waitUntil(() => failures.length === 1, { timeout: 5000 });
      const reported = () => error.mock.calls.filter(([m]) => m === '[isoloop] kernel.watch');
      await vi.waitUntil(() => reported().length > 0, { timeout: 2000 });
      const message = failures[0];
      expect(reported()).toEqual([
        ['[isoloop] kernel.watch', expect.objectContaining({ code: 'bus_unavailable', message })],
      ]);
      expect(views).toEqual([]);
    },
  );

  it('throws at once without contracts', () => {
    const kernel = createKernel({
      workers: { isolateBootstrap: worker('../../../runtime/src/bootstrap.ts') },
    });
    kernels.push(kernel);
    expect(() => kernel.watch(count, () => {})).toThrow(/contracts/);
  });
});
