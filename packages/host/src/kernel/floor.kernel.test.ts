// The version range as shipped (ADR 0012, decision 4): this host refuses an
// isolate built before 0.2 (*Changing a member by stamp*, point 4) or after
// this version (#750), in a worker of its own and in a pool, and nothing that
// isolate does reaches the bus: its `start` is never called.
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
const channels: BroadcastChannel[] = [];
afterEach(async () => {
  for (const c of channels.splice(0)) c.close();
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
  /** The refused isolates whose `start` ran. A publish alone can be lost as the host ends the worker. */
  const started: unknown[] = [];
  const channel = new BroadcastChannel('isoloop-test-started');
  channels.push(channel);
  channel.addEventListener('message', (e: MessageEvent<unknown>) => started.push(e.data));
  return { kernel, records, failed, started };
}

const range = `this host runs 0.2 to ${VERSION}`;

describe.each([
  ['built before 0.2', 'stamped-0-1', 'isolate_too_old', `built for 0.1, ${range}`],
  ['built after this version', 'stamped-99-0', 'runtime_too_old', `built for 99.0, ${range}`],
])('an isolate %s', (_built, src, reason, message) => {
  it.each([
    ['in its own worker', {}],
    ['in a pool', { pool: 'p' }],
  ])(`%s fails with ${reason}, final, and is never started`, async (_, place) => {
    const { kernel, records, failed, started } = setup();
    // A pool member that stays up, and the proof that the bus delivers.
    kernel.spawn({
      id: 'new',
      src: fixture('bus-isolate'),
      grants: ALL,
      config: { mode: 'flaky' },
      ...place,
    });
    await vi.waitUntil(() => records.length === 1, { timeout: 4000 });

    const refused = kernel.spawn({ id: 'refused', src: fixture(src), grants: ALL, ...place });
    await vi.waitUntil(() => refused.snapshot().state === 'failed', { timeout: 4000 });
    await new Promise((r) => setTimeout(r, 400));

    expect(failed).toMatchObject([{ id: 'refused', reason }]);
    expect(failed[0]?.message).toContain(message);
    expect(refused.snapshot()).toMatchObject({ state: 'failed', restarts: 0 });
    expect(started).toEqual([]);
    expect(records).toHaveLength(1);
    expect(kernel.isolates().find((s) => s.id === 'new')?.state).toBe('running');
  });
});
