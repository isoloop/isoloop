// `stop()`, `restart()` and `spawn()` called from inside a `kernel.on`
// listener, while the kernel is still carrying out what caused the event.
import { afterEach, describe, expect, it, vi } from 'vitest';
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

describe.each(['headless', 'visual'] as const)('a call from a listener, %s isolate', (kind) => {
  const surfaces = kind === 'visual' ? 1 : 0;
  const NOTHING = { isolates: [], workers: 0, surfaces: 0 };
  const ONE_RUNNING = { isolates: ['running'], workers: 1, surfaces };

  /**
   * A kernel where another isolate, `other`, runs already; a manifest for
   * isolate `A`, and every event about `A` in order.
   */
  async function setup() {
    const kernel = createKernel({
      workers: { isolateBootstrap: bootstrap },
      supervisor: { backoff: { initialMs: BACKOFF_MS, factor: 1 } },
    });
    kernels.push(kernel);
    // Listening before the test does, so an event is logged ahead of what the
    // test's own listener causes.
    const log: string[] = [];
    const add = (id: string, what: string): void => {
      if (id === 'A') log.push(what);
    };
    kernel.on('isolate:state', (e) => add(e.id, `${e.prev}>${e.state}`));
    kernel.on('isolate:ready', (e) => add(e.id, 'ready'));
    kernel.on('isolate:crash', (e) => add(e.id, 'crash'));
    kernel.on('isolate:failed', (e) => add(e.id, 'failed'));
    const get = (id: string) => kernel.isolates().find((i) => i.id === id);
    const running = (id = 'A') =>
      vi.waitUntil(() => get(id)?.state === 'running', { timeout: 5000 });
    kernel.spawn({ id: 'other', src: counter });
    await running('other');
    const surface = document.createElement('section');
    document.body.append(surface);
    const manifest = { id: 'A', src: counter, ...(kind === 'visual' ? { surface } : {}) };
    /** What there is besides `other`: isolates, live workers, and surfaces in the page. */
    const left = () => {
      expect(get('other')).toMatchObject({ state: 'running', restarts: 0 });
      return {
        isolates: kernel.isolates().flatMap((i) => (i.id === 'other' ? [] : [i.state])),
        workers: kernel.debug.workers().live - 1,
        surfaces: surface.querySelectorAll('iso-surface').length,
      };
    };
    /**
     * Crashes the running `A`, and returns once a restart after the backoff
     * would have begun: on a faked clock, so that it's certain. The log
     * starts at the crash.
     */
    const crash = async (): Promise<void> => {
      log.length = 0;
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      await kernel.inspect().kill('A');
      vi.advanceTimersByTime(BACKOFF_MS);
      vi.useRealTimers();
    };
    return { kernel, log, manifest, left, running, crash, get };
  }

  it('stop() from `loading` ends the worker that has just started, and leaves nothing', async () => {
    const { kernel, log, manifest, left } = await setup();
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

  it('stop() from the `loading` of a restart does the same', async () => {
    const { kernel, log, manifest, left, running, crash } = await setup();
    kernel.spawn(manifest);
    await running();
    let stopped: Promise<void> | undefined;
    kernel.on('isolate:state', (e) => {
      if (e.state === 'loading') stopped = kernel.stop('A');
    });
    await crash();
    expect(log.slice(-2)).toEqual(['restarting>loading', 'loading>stopped']);
    await stopped;
    expect(left()).toEqual(NOTHING);
  });

  it('stop() from `isolate:crash` leaves nothing, and no restart follows', async () => {
    const { kernel, log, manifest, left, running, crash } = await setup();
    kernel.spawn(manifest);
    await running();
    kernel.on('isolate:crash', () => void kernel.stop('A'));
    await crash();
    expect(left()).toEqual(NOTHING);
    // `crashed>restarting` arrives after `stopped`, which is a known fault
    // (#809). It's held here so that it can't change unnoticed: the fix for
    // #809 changes this line.
    expect(log).toEqual(['running>crashed', 'crash', 'restarting>stopped', 'crashed>restarting']);
  });

  it('restart() from `isolate:crash` gives one restart, in one worker, each time', async () => {
    const { kernel, log, manifest, left, running, crash, get } = await setup();
    kernel.spawn(manifest);
    await running();
    kernel.on('isolate:crash', () => void kernel.restart('A'));
    const crashAgain = async (restarts: number): Promise<void> => {
      await crash();
      await running();
      expect(log).toEqual([
        'running>crashed',
        'crash',
        'crashed>restarting',
        'restarting>loading',
        'ready',
        'loading>running',
      ]);
      expect(left()).toEqual(ONE_RUNNING);
      expect(get('A')?.restarts).toBe(restarts);
    };
    await crashAgain(1);
    await crashAgain(2);
  });

  it('restart() from `running` has ended the old worker by the time it returns', async () => {
    const { kernel, log, manifest, left, get } = await setup();
    const returned: unknown[] = [];
    kernel.on('isolate:state', (e) => {
      if (e.state !== 'running' || returned.length === 2) return;
      void kernel.restart('A');
      returned.push(left());
    });
    kernel.spawn(manifest);
    await vi.waitUntil(() => log.filter((x) => x === 'loading>running').length === 3, {
      timeout: 5000,
    });
    const restarting = { isolates: ['restarting'], workers: 0, surfaces };
    expect(returned).toEqual([restarting, restarting]);
    const start = ['restarting>loading', 'ready', 'loading>running'];
    const again = ['running>restarting', ...start];
    expect(log).toEqual([...start, ...again, ...again]);
    expect(left()).toEqual(ONE_RUNNING);
    // Asked for, so not counted as a restart after a crash.
    expect(get('A')?.restarts).toBe(0);
  });

  it('stop() and spawn() of one id from `isolate:crash` give one new isolate, each time', async () => {
    const { kernel, log, manifest, left, running, crash, get } = await setup();
    kernel.spawn(manifest);
    await running();
    kernel.on('isolate:crash', () => {
      void kernel.stop('A');
      kernel.spawn(manifest);
    });
    const crashAgain = async (): Promise<void> => {
      await crash();
      await running();
      expect(left()).toEqual(ONE_RUNNING);
      // The new isolate has no crash behind it.
      expect(get('A')?.restarts).toBe(0);
      // `crashed>restarting` is the old isolate's, late for the same reason as
      // above: the fix for #809 changes this line too.
      expect(log).toEqual([
        'running>crashed',
        'crash',
        'restarting>stopped',
        'restarting>loading',
        'crashed>restarting',
        'ready',
        'loading>running',
      ]);
    };
    await crashAgain();
    await crashAgain();
  });
});
