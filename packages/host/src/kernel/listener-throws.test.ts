// A `kernel.on` listener that throws: it's logged, and neither the other
// listeners nor the kernel's own work after the event is lost.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import list, { report, type Report } from '../__fixtures__/contracts';
import { createKernel, type Kernel, type KernelConfig } from '../index';

const url = (path: string): string => new URL(path, import.meta.url).href;
const worker = (path: string): string => `${url(path)}?worker_file&type=module`;

const kernels: Kernel[] = [];
/** Errors that reached the page: a listener's error must not. */
const onPage: string[] = [];
const collect = (e: ErrorEvent): void => {
  onPage.push(e.message);
  e.preventDefault();
  e.stopImmediatePropagation();
};
beforeEach(() => {
  onPage.length = 0;
  window.addEventListener('error', collect, true);
});
afterEach(async () => {
  await Promise.all(kernels.splice(0).map((k) => k.destroy()));
  window.removeEventListener('error', collect, true);
  vi.restoreAllMocks();
});

function setup(workers: KernelConfig['workers'], extra: Partial<KernelConfig> = {}): Kernel {
  const kernel = createKernel({ workers, supervisor: { backoff: { initialMs: 50 } }, ...extra });
  kernels.push(kernel);
  return kernel;
}

const bug = new Error('listener bug');
const throws = (): void => {
  throw bug;
};
const logs = () => vi.spyOn(console, 'error').mockImplementation(() => {});
const real = { isolateBootstrap: worker('../../../runtime/src/bootstrap.ts') };

it('spawn returns, the error is logged with the event, and the other listeners run', async () => {
  const error = logs();
  const kernel = setup(real);
  const states: string[] = [];
  kernel.on('isolate:state', throws);
  kernel.on('isolate:state', (e) => states.push(e.state));
  const handle = kernel.spawn({ id: 'A', src: url('../__fixtures__/timer-throws.ts') });
  await vi.waitUntil(() => handle.snapshot().state === 'running', { timeout: 5000 });
  expect(states).toEqual(['loading', 'running']);
  expect(error.mock.calls).toEqual([
    ["[isoloop] kernel.on('isolate:state') listener threw", bug],
    ["[isoloop] kernel.on('isolate:state') listener threw", bug],
  ]);
  expect(onPage).toEqual([]);
});

it('on isolate:crash, the isolate is still restarted', async () => {
  logs();
  const kernel = setup(real);
  let crashes = 0;
  kernel.on('isolate:crash', () => {
    crashes++;
    throw bug;
  });
  const handle = kernel.spawn({ id: 'A', src: url('../__fixtures__/timer-throws.ts') });
  await vi.waitUntil(() => crashes === 1, { timeout: 5000 });
  await vi.waitUntil(() => handle.snapshot().state === 'running', { timeout: 5000 });
  expect(handle.snapshot().restarts).toBe(1);
  expect(onPage).toEqual([]);
});

it('on bus:restart, running isolates and host subscriptions are still connected to the new bus', async () => {
  logs();
  const kernel = setup(
    {
      isolateBootstrap: worker('../__fixtures__/bus-bootstrap.ts'),
      bus: worker('../../../bus/src/worker.ts'),
    },
    { contracts: { url: url('../__fixtures__/contracts.ts'), list } },
  );
  const reports: Report[] = [];
  kernel.subscribe(report, (r) => reports.push(r.value), { from: 'earliest' });
  kernel.spawn({
    id: 'X',
    src: url('../__fixtures__/throws.ts'), // never imported by the test bootstrap
    grants: { publish: ['*'], subscribe: ['*'] },
    config: { topics: ['count.v1'] },
  });
  await vi.waitUntil(() => reports.length > 0, { timeout: 5000 });
  kernel.on('bus:restart', throws);
  kernel.debug.crashBus();
  await vi.waitUntil(() => reports.at(-1)?.ports === 2, { timeout: 5000 });
  expect(onPage).toEqual([]);
});
