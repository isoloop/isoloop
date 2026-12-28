// The order in which the kernel hands out its events: at once, the inspection
// feed before the listeners, and the bus before the isolates.
import { afterEach, expect, it, vi } from 'vitest';
import list from '../__fixtures__/contracts';
import { createKernel, type Kernel, type KernelConfig } from '../index';

const bootstrap = `${new URL('../../../runtime/src/bootstrap.ts', import.meta.url).href}?worker_file&type=module`;
const counter = new URL('../__fixtures__/counter.ts', import.meta.url).href;

/** A stand-in for any worker: it starts, and never says a word. */
const silent = URL.createObjectURL(new Blob([''], { type: 'text/javascript' }));

const kernels: Kernel[] = [];
afterEach(async () => {
  await Promise.all(kernels.splice(0).map((k) => k.destroy()));
  vi.useRealTimers();
});

function setup(config: KernelConfig): Kernel {
  const kernel = createKernel(config);
  kernels.push(kernel);
  return kernel;
}

it('hands an event to listeners at once: `loading` is heard before spawn() returns', () => {
  const kernel = setup({ workers: { isolateBootstrap: bootstrap } });
  const states: string[] = [];
  kernel.on('isolate:state', (e) => states.push(e.state));
  kernel.spawn({ id: 'A', src: counter });
  expect(states).toEqual(['loading']);
});

it('tells the inspection feed first, so what a listener causes comes after it there', () => {
  const kernel = setup({ workers: { isolateBootstrap: bootstrap } });
  const inspector = kernel.inspect();
  const read: unknown[] = [];
  inspector.on((m) => {
    if (m.t === 'event') read.push(m.p.data['state']);
  });
  kernel.on('isolate:state', (e) => {
    if (e.state === 'loading') void kernel.stop('A');
  });
  kernel.spawn({ id: 'A', src: counter });
  // Both what a reader gets as it happens and the recent events kept for later ones.
  expect(read).toEqual(['loading', 'stopped']);
  expect(inspector.snapshot().events.map((e) => e.data['state'])).toEqual(['loading', 'stopped']);
});

it('judges the bus before the isolates when both run out of time in one check', () => {
  // On a faked clock both workers start at the same moment, and neither ever
  // says `ready`: the same check finds both too late.
  vi.useFakeTimers({ toFake: ['performance', 'setInterval', 'clearInterval'] });
  const kernel = setup({
    contracts: { url: 'about:blank', list },
    workers: { isolateBootstrap: silent, bus: silent },
    heartbeat: { readyTimeoutMs: 1000 },
    routing: false,
  });
  const crashes: { event: string; reason: string; at: number }[] = [];
  for (const event of ['isolate:crash', 'bus:crash'] as const)
    kernel.on(event, (e) => crashes.push({ event, reason: e.reason, at: performance.now() }));
  kernel.spawn({ id: 'A', src: counter });
  vi.advanceTimersByTime(1200);
  expect(crashes.map((c) => [c.event, c.reason])).toEqual([
    ['bus:crash', 'ready_timeout'],
    ['isolate:crash', 'ready_timeout'],
  ]);
  expect(crashes[0]?.at).toBe(crashes[1]?.at);
});
