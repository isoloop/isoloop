// The version floor as shipped (ADR 0012, *Changing a member by stamp*, point
// 4): this host refuses an isolate built before 0.2, in a worker of its own
// and in a pool, and nothing that isolate does reaches the bus.
import { afterEach, describe, expect, it, vi } from 'vitest';
import list, { report } from '../__fixtures__/contracts';
import { createKernel, type Kernel, type KernelEvents } from '../index';
import { VERSION } from './version';

const worker = (path: string): string =>
  `${new URL(path, import.meta.url).href}?worker_file&type=module`;
const fixture = (name: string): string =>
  new URL(`../__fixtures__/${name}.ts`, import.meta.url).href;
const ALL = { publish: ['*'], subscribe: ['*'] };

const kernels: Kernel[] = [];
afterEach(async () => {
  await Promise.all(kernels.splice(0).map((k) => k.destroy()));
});

function setup() {
  const kernel = createKernel({
    contracts: { url: fixture('contracts'), list },
    workers: {
      isolateBootstrap: worker('../../../runtime/src/bootstrap.ts'),
      bus: worker('../../../bus/src/worker.ts'),
    },
  });
  kernels.push(kernel);
  const records: unknown[] = [];
  kernel.subscribe(report, (r) => records.push(r.value), { from: 'earliest' });
  const failed: KernelEvents['isolate:failed'][] = [];
  kernel.on('isolate:failed', (e) => failed.push(e));
  return { kernel, records, failed };
}

describe('an isolate built before 0.2', () => {
  it.each([
    ['in its own worker', {}],
    ['in a pool', { pool: 'p' }],
  ])('%s fails with isolate_too_old, final, and publishes nothing', async (_, place) => {
    const { kernel, records, failed } = setup();
    // A pool member that stays up, and the proof that the bus delivers.
    kernel.spawn({
      id: 'new',
      src: fixture('bus-isolate'),
      grants: ALL,
      config: { mode: 'flaky' },
      ...place,
    });
    await vi.waitUntil(() => records.length === 1, { timeout: 4000 });

    const old = kernel.spawn({ id: 'old', src: fixture('stamped-0-1'), grants: ALL, ...place });
    await vi.waitUntil(() => old.snapshot().state === 'failed', { timeout: 4000 });
    await new Promise((r) => setTimeout(r, 400));

    expect(failed).toMatchObject([{ id: 'old', reason: 'isolate_too_old' }]);
    expect(failed[0]?.message).toContain(`built for 0.1, this host runs 0.2 to ${VERSION}`);
    expect(old.snapshot()).toMatchObject({ state: 'failed', restarts: 0 });
    expect(records).toHaveLength(1);
    expect(kernel.isolates().find((s) => s.id === 'new')?.state).toBe('running');
  });
});
