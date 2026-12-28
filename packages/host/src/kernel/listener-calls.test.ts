// `stop()`, `restart()` and `spawn()` called from inside a `kernel.on`
// listener, while the kernel is still carrying out what caused the event.
import { afterEach, expect, it, vi } from 'vitest';
import { createKernel, type Kernel } from '../index';

const bootstrap = `${new URL('../../../runtime/src/bootstrap.ts', import.meta.url).href}?worker_file&type=module`;
const counter = new URL('../__fixtures__/counter.ts', import.meta.url).href;

/** The wait before the first restart. */
const BACKOFF_MS = 50;

const kernels: Kernel[] = [];
afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(kernels.splice(0).map((k) => k.destroy()));
  document.body.replaceChildren();
});

/** A kernel, a surface for isolate `A`, and every event about `A` in order. */
function setup() {
  const kernel = createKernel({
    workers: { isolateBootstrap: bootstrap },
    supervisor: { backoff: { initialMs: BACKOFF_MS } },
  });
  kernels.push(kernel);
  // Listening before the test does, so an event is logged ahead of what the
  // test's own listener causes.
  const log: string[] = [];
  kernel.on('isolate:state', (e) => log.push(`${e.prev}>${e.state}`));
  kernel.on('isolate:ready', () => log.push('ready'));
  kernel.on('isolate:crash', () => log.push('crash'));
  kernel.on('isolate:failed', () => log.push('failed'));
  const surface = document.createElement('section');
  document.body.append(surface);
  const manifest = { id: 'A', src: counter, surface };
  /** What there is: isolates, live workers, and surfaces in the page. */
  const left = () => ({
    isolates: kernel.isolates().map((i) => i.state),
    workers: kernel.debug.workers().live,
    surfaces: surface.querySelectorAll('iso-surface').length,
  });
  const running = () =>
    vi.waitUntil(() => kernel.isolates()[0]?.state === 'running', { timeout: 5000 });
  return { kernel, log, manifest, left, running };
}

type Setup = ReturnType<typeof setup>;

/**
 * Crashes the running `A`, and returns once a restart after the backoff would
 * have begun: on a faked clock, so that it's certain. The log starts at the crash.
 */
async function crash({ kernel, log }: Setup): Promise<void> {
  log.length = 0;
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  await kernel.inspect().kill('A');
  vi.advanceTimersByTime(BACKOFF_MS);
  vi.useRealTimers();
}

const NOTHING = { isolates: [], workers: 0, surfaces: 0 };
const ONE_RUNNING = { isolates: ['running'], workers: 1, surfaces: 1 };

it('stop() from `loading` ends the worker that has just started, and leaves nothing', async () => {
  const { kernel, log, manifest, left } = setup();
  let stopped: Promise<void> | undefined;
  kernel.on('isolate:state', (e) => {
    if (e.state === 'loading') stopped = kernel.stop('A');
  });
  kernel.spawn(manifest);
  expect(log).toEqual(['restarting>loading', 'loading>stopped']);
  // It resolves once the worker is gone, so it has to know about the worker.
  await stopped;
  expect(left()).toEqual(NOTHING);
  expect(log).toHaveLength(2);
});

it('stop() from `isolate:crash` leaves nothing, and no restart follows', async () => {
  const t = setup();
  t.kernel.spawn(t.manifest);
  await t.running();
  t.kernel.on('isolate:crash', () => void t.kernel.stop('A'));
  await crash(t);
  expect(t.left()).toEqual(NOTHING);
  // `crashed>restarting` arrives after `stopped`, which is a known fault
  // (#809). It's held here so that it can't change unnoticed: the fix for
  // #809 changes this line.
  expect(t.log).toEqual(['running>crashed', 'crash', 'restarting>stopped', 'crashed>restarting']);
});

it('restart() from `isolate:crash` gives one restart, in one worker', async () => {
  const t = setup();
  t.kernel.spawn(t.manifest);
  await t.running();
  t.kernel.on('isolate:crash', () => void t.kernel.restart('A'));
  await crash(t);
  await t.running();
  expect(t.log).toEqual([
    'running>crashed',
    'crash',
    'crashed>restarting',
    'restarting>loading',
    'ready',
    'loading>running',
  ]);
  expect(t.left()).toEqual(ONE_RUNNING);
  expect(t.kernel.isolates()[0]?.restarts).toBe(1);
});

it('restart() from `running` has ended the old worker by the time it returns', async () => {
  const { kernel, log, manifest, left } = setup();
  let returned: ReturnType<typeof left> | undefined;
  kernel.on('isolate:state', (e) => {
    if (e.state !== 'running' || returned) return;
    void kernel.restart('A');
    returned = left();
  });
  kernel.spawn(manifest);
  await vi.waitUntil(() => log.filter((x) => x === 'loading>running').length === 2, {
    timeout: 5000,
  });
  expect(returned).toEqual({ isolates: ['restarting'], workers: 0, surfaces: 1 });
  expect(log).toEqual([
    'restarting>loading',
    'ready',
    'loading>running',
    'running>restarting',
    'restarting>loading',
    'ready',
    'loading>running',
  ]);
  expect(left()).toEqual(ONE_RUNNING);
});

it('stop() and spawn() of one id from `isolate:crash` give one new isolate', async () => {
  const t = setup();
  t.kernel.spawn(t.manifest);
  await t.running();
  t.kernel.on('isolate:crash', () => {
    void t.kernel.stop('A');
    t.kernel.spawn(t.manifest);
  });
  await crash(t);
  await t.running();
  expect(t.left()).toEqual(ONE_RUNNING);
  // The new isolate has no crash behind it.
  expect(t.kernel.isolates()[0]?.restarts).toBe(0);
  // `crashed>restarting` is the old isolate's, late for the same reason as
  // above: the fix for #809 changes this line too.
  expect(t.log).toEqual([
    'running>crashed',
    'crash',
    'restarting>stopped',
    'restarting>loading',
    'crashed>restarting',
    'ready',
    'loading>running',
  ]);
});
