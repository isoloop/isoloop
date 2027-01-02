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
    // In the order the states changed, `stopped` last (#809).
    expect(log).toEqual(['running>crashed', 'crash', 'crashed>restarting', 'restarting>stopped']);
  });

  it('restart() from `stopped` does nothing: the stop wins, and no worker is left', async () => {
    const { kernel, log, manifest, left, running } = await setup();
    kernel.spawn(manifest);
    await running();
    const restarts: Promise<void>[] = [];
    kernel.on('isolate:state', (e) => {
      if (e.id === 'A' && e.state === 'stopped') restarts.push(kernel.restart('A'));
    });
    log.length = 0;
    await kernel.stop('A');
    await Promise.all(restarts);
    expect(restarts).toHaveLength(1);
    // A restart would have begun from a timer of 0 ms.
    await new Promise((r) => setTimeout(r, 20));
    expect(log).toEqual(['running>stopped']);
    expect(left()).toEqual(NOTHING);
    await kernel.destroy();
    expect(kernel.debug.workers().live).toBe(0);
  });

  it('stop() and spawn() of one id from `stopped` give one new isolate, which is listed', async () => {
    const { kernel, log, manifest, left, running } = await setup();
    kernel.spawn(manifest);
    await running();
    const off = kernel.on('isolate:state', (e) => {
      if (e.id !== 'A' || e.state !== 'stopped') return;
      off();
      void kernel.stop('A');
      kernel.spawn(manifest);
    });
    log.length = 0;
    await kernel.stop('A');
    await running();
    expect(left()).toEqual(ONE_RUNNING);
    expect(log).toEqual(['running>stopped', 'restarting>loading', 'ready', 'loading>running']);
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

  it.each([
    { from: '`isolate:crash`', event: 'isolate:crash' },
    { from: '`isolate:state`, on `restarting`,', event: 'isolate:state' },
  ] as const)('restart() from $from starts it without the backoff', async ({ event }) => {
    const { kernel, log, manifest, running } = await setup();
    kernel.spawn(manifest);
    await running();
    kernel.on(event, (e) => {
      if (!('state' in e) || e.state === 'restarting') void kernel.restart('A');
    });
    log.length = 0;
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await kernel.inspect().kill('A');
    vi.advanceTimersByTime(0);
    expect(log.slice(0, 4)).toEqual([
      'running>crashed',
      'crash',
      'crashed>restarting',
      'restarting>loading',
    ]);
    // And the backoff's own restart doesn't come on top.
    vi.advanceTimersByTime(BACKOFF_MS);
    vi.useRealTimers();
    await running();
    expect(log.filter((x) => x === 'restarting>loading')).toHaveLength(1);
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
      // All of the old isolate's events come before the new one's (#809).
      expect(log).toEqual([
        'running>crashed',
        'crash',
        'crashed>restarting',
        'restarting>stopped',
        'restarting>loading',
        'ready',
        'loading>running',
      ]);
    };
    await crashAgain();
    await crashAgain();
  });
});

describe.each(['isolate:state', 'isolate:failed', 'its own fallback'] as const)(
  'a failed isolate restarted from %s',
  (from) => {
    it('runs again without the fallback over it', async () => {
      const kernel = createKernel({
        workers: { isolateBootstrap: bootstrap },
        supervisor: { strategy: 'never' },
      });
      kernels.push(kernel);
      const log: string[] = [];
      const surface = document.createElement('section');
      document.body.append(surface);
      kernel.on('isolate:state', (e) => {
        log.push(`${e.prev}>${e.state}`);
        if (from === 'isolate:state' && e.state === 'failed') void kernel.restart('A');
      });
      kernel.on('isolate:failed', () => {
        log.push('failed');
        if (from === 'isolate:failed') void kernel.restart('A');
      });
      const ready = () => vi.waitUntil(() => log.at(-1) === 'loading>running', { timeout: 5000 });
      let shown = 0;
      kernel.spawn({
        id: 'A',
        src: counter,
        surface,
        fallback: (_slot, info) => {
          shown++;
          if (from === 'its own fallback') info.respawn();
        },
      });
      await ready();
      log.length = 0;
      await kernel.inspect().kill('A');
      await ready();
      expect(log).toEqual([
        'running>crashed',
        'crashed>failed',
        'failed',
        'failed>restarting',
        'restarting>loading',
        'loading>running',
      ]);
      expect(shown).toBe(1);
      const cover = surface
        .querySelector('iso-surface')
        ?.shadowRoot?.querySelector('.iso-fallback');
      expect(cover).toHaveProperty('hidden', true);
    });
  },
);

/** A listener that acts, then one that logs: the later one hears what the first caused. */
async function setupLate(
  act: (kernel: Kernel, e: { id: string; state: string }) => void,
  strategy: 'never' | 'one-for-one' = 'never',
) {
  const kernel = createKernel({
    workers: { isolateBootstrap: bootstrap },
    supervisor: { strategy },
  });
  kernels.push(kernel);
  const log: string[] = [];
  kernel.on('isolate:state', (e) => log.push(`first ${e.state}`));
  kernel.on('isolate:state', (e) => act(kernel, e));
  const late: string[] = [];
  kernel.on('isolate:state', (e) => late.push(`${e.prev}>${e.state}`));
  kernel.on('isolate:crash', () => late.push('crash'));
  kernel.on('isolate:failed', () => late.push('failed'));
  kernel.spawn({ id: 'A', src: counter });
  return { kernel, late, log };
}
const runs = (late: string[], times = 1) =>
  vi.waitUntil(() => late.filter((x) => x === 'loading>running').length === times, {
    timeout: 5000,
  });

describe('every listener hears one isolate’s events in the order its states changed', () => {
  it('stop() on `running`', async () => {
    const returned: string[][] = [];
    const { late, log } = await setupLate((kernel, e) => {
      if (e.state !== 'running') return;
      void kernel.stop('A');
      returned.push([...late]);
    });
    await runs(late);
    const all = ['restarting>loading', 'loading>running', 'running>stopped'];
    expect(late).toEqual(all);
    // All of it before `stop()` returned, and each listener once per event.
    expect(returned).toEqual([all]);
    expect(log).toEqual(['first loading', 'first running', 'first stopped']);
  });

  it.each([
    { strategy: 'one-for-one', end: ['crashed>restarting', 'restarting>stopped'] },
    // It has failed by then, so nothing is left to stop.
    { strategy: 'never', end: ['crashed>failed', 'failed'] },
  ] as const)('stop() on `crashed`, strategy $strategy', async ({ strategy, end }) => {
    const { kernel, late } = await setupLate((k, e) => {
      if (e.state === 'crashed') void k.stop('A');
    }, strategy);
    await runs(late);
    late.length = 0;
    await kernel.inspect().kill('A');
    expect(late).toEqual(['running>crashed', 'crash', ...end]);
    expect(kernel.isolates()).toEqual([]);
  });

  it('restart() on `failed`', async () => {
    const { kernel, late } = await setupLate((k, e) => {
      if (e.state === 'failed') void k.restart('A');
    });
    await runs(late);
    late.length = 0;
    await kernel.inspect().kill('A');
    await runs(late);
    expect(late).toEqual([
      'running>crashed',
      'crash',
      'crashed>failed',
      'failed',
      'failed>restarting',
      'restarting>loading',
      'loading>running',
    ]);
  });

  it('stop() and spawn() of one id on `running`, and a throw after it', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    let done = false;
    const { kernel, late } = await setupLate((k, e) => {
      if (e.state !== 'running' || done) return;
      done = true;
      void k.stop('A');
      k.spawn({ id: 'A', src: counter });
      throw new Error('a bug of the page');
    });
    await runs(late, 2);
    expect(late).toEqual([
      'restarting>loading',
      'loading>running',
      'running>stopped',
      'restarting>loading',
      'loading>running',
    ]);
    expect(error).toHaveBeenCalledTimes(1);
    error.mockRestore();
    expect(kernel.isolates()).toHaveLength(1);
  });
});

it('a pool member restarted before its turn in a crash of the shared worker reports no crash', async () => {
  const kernel = createKernel({
    workers: { isolateBootstrap: bootstrap },
    supervisor: { backoff: { initialMs: BACKOFF_MS, factor: 1 } },
  });
  kernels.push(kernel);
  const ids = ['A', 'B', 'C'];
  for (const id of ids) kernel.spawn({ id, src: counter, pool: 'p' });
  const allRun = () =>
    vi.waitUntil(() => kernel.isolates().every((i) => i.state === 'running'), { timeout: 5000 });
  await allRun();
  const crashed: string[] = [];
  kernel.on('isolate:crash', (e) => {
    crashed.push(e.id);
    if (e.id === 'A') void kernel.restart('B');
  });
  await kernel.inspect().kill('A');
  expect(crashed).toEqual(['A', 'C']);
  await allRun();
  expect(kernel.debug.workers()).toMatchObject({ live: 1 });
  expect(new Set(kernel.debug.workers().pools['p'])).toEqual(new Set(ids));
});
