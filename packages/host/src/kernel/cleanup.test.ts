// What ends with an isolate, and what ends with the kernel: a removed
// isolate's fallback, its canvases' resize observers, and the kernel's own
// listeners and timer.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { standInWorkers } from '../__fixtures__/sleep-workers';
import { createKernel, type Kernel, type KernelConfig } from '../index';

const url = (path: string): string => new URL(path, import.meta.url).href;

const kernels: Kernel[] = [];
afterEach(async () => {
  await Promise.all(kernels.splice(0).map((k) => k.destroy()));
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

function setup(config: Partial<KernelConfig> = {}): Kernel {
  const kernel = createKernel({ workers: { isolateBootstrap: 'unused.js' }, ...config });
  kernels.push(kernel);
  return kernel;
}

const ones = (n: number): number[] => Array.from({ length: n }, () => 1);

function newSurface(): HTMLElement {
  const el = document.createElement('div');
  document.body.append(el);
  return el;
}

/** `A` failed and was stopped; `retry` is what its fallback was given to start it again. */
async function removedIsolate() {
  const workers = standInWorkers();
  const kernel = setup({ supervisor: { strategy: 'never' } });
  const events: string[] = [];
  kernel.on('isolate:state', (e) => events.push(`${e.id} ${e.state}`));
  let retry: (() => void) | undefined;
  const spawnA = () =>
    kernel.spawn({
      id: 'A',
      src: 'unused.js',
      surface: newSurface(),
      fallback: (_el, info) => {
        retry = info.respawn;
      },
    });
  spawnA();
  workers.last('A').ready();
  workers.last('A').say('error', { fatal: true, message: 'broken' });
  if (!retry) throw new Error('no fallback was shown');
  await kernel.stop('A');
  /** Restarts another isolate, whose timer is later than any the retry set. */
  const later = async () => {
    kernel.spawn({ id: 'B', src: 'unused.js' });
    void kernel.restart('B');
    await vi.waitFor(() => expect(workers.made.filter((w) => w.name === 'B')).toHaveLength(2));
  };
  const madeForA = () => workers.made.filter((w) => w.name === 'A').length;
  return { events, retry, spawnA, later, madeForA };
}

describe("a removed isolate's fallback", () => {
  it("can't start it again", async () => {
    const { events, retry, later, madeForA } = await removedIsolate();
    events.length = 0;
    retry();
    expect(events).toEqual([]);
    await later();
    expect(madeForA()).toBe(1);
  });

  it('leaves a new isolate with the same id alone', async () => {
    const { events, retry, spawnA, later, madeForA } = await removedIsolate();
    spawnA();
    events.length = 0;
    retry();
    expect(events).toEqual([]);
    await later();
    expect(madeForA()).toBe(2);
  });
});

it("disconnects every canvas's resize observer when its worker is gone: restarted, asleep or stopped", async () => {
  const observers: { canvas: boolean; disconnected: number }[] = [];
  vi.stubGlobal(
    'ResizeObserver',
    class extends ResizeObserver {
      readonly #seen = { canvas: false, disconnected: 0 };
      override observe(el: Element, o?: ResizeObserverOptions): void {
        this.#seen.canvas = el instanceof HTMLCanvasElement;
        observers.push(this.#seen);
        super.observe(el, o);
      }
      override disconnect(): void {
        this.#seen.disconnected++;
        super.disconnect();
      }
    },
  );
  const kernel = setup({
    workers: {
      isolateBootstrap: `${url('../../../runtime/src/bootstrap.ts')}?worker_file&type=module`,
    },
  });
  const surfaces = ['A', 'B'].map((id) => {
    const surface = newSurface();
    kernel.spawn({
      id,
      src: url('../__fixtures__/sleep-canvases.ts'),
      surface,
      suspend: { whenIdle: { afterMs: 100 } },
    });
    return surface;
  });
  const show = (display: string) => {
    for (const s of surfaces) s.style.display = display;
  };
  /** For each observer on a canvas, in the order they were made: how often it was disconnected. */
  const seen = () => observers.filter((o) => o.canvas).map((o) => o.disconnected);
  /** Waits for the four canvases of a new start, all others being done with. */
  const started = (before: number) =>
    vi.waitFor(() => expect(seen()).toEqual([...ones(before), 0, 0, 0, 0]), { timeout: 8000 });

  await started(0);
  for (const id of ['A', 'B']) void kernel.restart(id);
  expect(seen()).toEqual(ones(4));

  await started(4);
  show('none');
  await vi.waitFor(() => expect(kernel.debug.workers().live).toBe(0), { timeout: 8000 });
  expect(seen()).toEqual(ones(8));

  show('');
  await started(8);
  await Promise.all(['A', 'B'].map((id) => kernel.stop(id)));
  expect(seen()).toEqual(ones(12));
});

describe('kernel.destroy()', () => {
  it('removes every listener createKernel added to the document and the window', async () => {
    const targets = [document, window];
    const added = targets.map((t) => vi.spyOn(t, 'addEventListener'));
    const kernel = setup();
    const calls = added.map((spy) => spy.mock.calls.slice());
    expect(calls[0]?.map(([type]) => type)).toEqual(
      expect.arrayContaining(['visibilitychange', 'resume', 'freeze']),
    );
    expect(calls[1]?.map(([type]) => type)).toContain('pagehide');
    const removed = targets.map((t) => vi.spyOn(t, 'removeEventListener'));
    // `removeEventListener` only works with the function that was added.
    const left = () =>
      calls
        .flatMap((of, i) =>
          of.filter(
            ([type, fn]) => !removed[i]?.mock.calls.some(([t, f]) => t === type && f === fn),
          ),
        )
        .map(([type]) => type);
    const destroyed = kernel.destroy();
    // At once, so that none of them runs while the isolates stop. The
    // router's may stay until they have.
    for (const type of ['visibilitychange', 'resume', 'freeze', 'pagehide'])
      expect(left()).not.toContain(type);
    await destroyed;
    expect(left()).toEqual([]);
  });

  it('ends the supervision check at once', () => {
    const started = vi.spyOn(globalThis, 'setInterval');
    const kernel = setup();
    const checks = started.mock.results.flatMap((r, i): unknown[] =>
      started.mock.calls[i]?.[1] === 50 ? [r.value] : [],
    );
    expect(checks).toHaveLength(1);
    const cleared = vi.spyOn(globalThis, 'clearInterval');
    void kernel.destroy();
    expect(cleared.mock.calls.map(([id]) => id)).toEqual(expect.arrayContaining(checks));
  });
});
