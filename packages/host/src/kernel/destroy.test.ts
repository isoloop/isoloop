// `kernel.destroy()` keeps the bus running for every isolate still stopping,
// the ones that began before the call included (#695).
import { afterEach, describe, expect, it, vi } from 'vitest';
import list, { out, page, told } from '../__fixtures__/respond-contracts';
import { createKernel, type Kernel } from '../index';

const url = (path: string): string => new URL(path, import.meta.url).href;
const worker = (path: string): string => `${url(path)}?worker_file&type=module`;

const kernels: Kernel[] = [];
afterEach(async () => {
  await Promise.all(kernels.splice(0).map((k) => k.destroy()));
});

/** How long `S` runs before its record, and again after it: together within the 1 s grace. */
const STOP_MS = 200;
/** The kernel ends a worker that hasn't shut down after this long. */
const GRACE_MS = 1000;

/**
 * A kernel with isolate `S` running. While it stops, `S` publishes `1`: `heard`
 * holds what the stopping isolates published, as the host got it.
 */
async function setup(stopMs = STOP_MS) {
  const kernel = createKernel({
    contracts: { url: url('../__fixtures__/respond-contracts.ts'), list },
    workers: {
      isolateBootstrap: worker('../../../runtime/src/bootstrap.ts'),
      bus: worker('../../../bus/src/worker.ts'),
    },
  });
  kernels.push(kernel);
  const heard: number[] = [];
  kernel.subscribe(told, (r) => heard.push(r.value));
  const ready: number[] = [];
  kernel.subscribe(out, (r) => ready.push(r.value.n));
  const spawn = (n: number): void => {
    kernel.spawn({
      id: 'S',
      src: url('../__fixtures__/last-words.ts'),
      grants: { publish: ['*'], subscribe: [] },
      config: { stopMs, n },
    });
  };
  spawn(1);
  await vi.waitUntil(() => ready.includes(1), { timeout: 5000 });
  return { kernel, heard, spawn };
}

describe('kernel.destroy() while an isolate is already stopping', () => {
  it('stop() not awaited: the isolate finishes on a running bus', async () => {
    const { kernel, heard } = await setup();
    void kernel.stop('S');
    await kernel.destroy();
    expect(heard).toEqual([1]);
  });

  it('called twice: the second call waits as the first does, and aborts no handler early', async () => {
    const { kernel, heard } = await setup();
    let signal: AbortSignal | undefined;
    kernel.respond(page, (_value, req) => {
      signal = req.signal;
      return new Promise(() => {}); // never answers
    });
    void kernel.request(page, { n: 1 }, { timeoutMs: 5000 }).catch(() => {});
    await vi.waitUntil(() => signal, { timeout: 5000 });
    const calls = [kernel.destroy(), kernel.destroy()];
    await new Promise((r) => setTimeout(r, STOP_MS / 4));
    expect(signal?.aborted).toBe(false);
    await Promise.all(calls);
    expect(signal?.aborted).toBe(true);
    expect(heard).toEqual([1]);
  });

  it('an isolate that hangs while it stops: destroy() waits for its grace, not for ever', async () => {
    const { kernel, heard } = await setup(60_000);
    const from = performance.now();
    void kernel.stop('S');
    await kernel.destroy();
    const took = performance.now() - from;
    expect(took).toBeGreaterThan(GRACE_MS - 100);
    expect(took).toBeLessThan(GRACE_MS + 1500); // room for a busy machine
    expect(kernel.debug.workers().live).toBe(0);
    expect(heard).toEqual([]);
  });

  it('stopped, and its id spawned again: the old instance finishes on a running bus', async () => {
    const { kernel, heard, spawn } = await setup();
    void kernel.stop('S');
    spawn(2);
    await kernel.destroy();
    // The second instance waits for the first, so it never started.
    expect(heard).toEqual([1]);
  });
});

describe('kernel.destroy() with a listener that stops isolates too', () => {
  const src = url('../__fixtures__/counter.ts');

  it.each([
    { does: 'stops the next one', act: (k: Kernel) => k.stop('B') },
    { does: 'stops the last one', act: (k: Kernel) => k.stop('C') },
    { does: 'calls destroy()', act: (k: Kernel) => k.destroy() },
    { does: 'restarts the next one', act: (k: Kernel) => k.restart('B') },
  ])('a listener that $does: every isolate and the bus end', async ({ act }) => {
    const ended = vi.spyOn(Worker.prototype, 'terminate');
    const { kernel } = await setup();
    for (const id of ['A', 'B', 'C']) kernel.spawn({ id, src });
    await vi.waitUntil(() => kernel.isolates().every((i) => i.state === 'running'), {
      timeout: 5000,
    });
    const stopped: string[] = [];
    const calls: Promise<void>[] = [];
    kernel.on('isolate:state', (e) => {
      if (e.state !== 'stopped') return;
      stopped.push(e.id);
      if (e.id === 'A') calls.push(act(kernel));
    });
    ended.mockClear();
    await kernel.destroy();
    await Promise.all(calls);
    expect(calls).toHaveLength(1);
    expect(stopped).toHaveLength(4);
    expect(new Set(stopped)).toEqual(new Set(['A', 'B', 'C', 'S']));
    expect(kernel.isolates()).toEqual([]);
    expect(kernel.debug.workers().live).toBe(0);
    // Theirs, and the bus worker.
    expect(new Set(ended.mock.contexts).size).toBe(5);
    ended.mockRestore();
  });
});

describe('kernel.destroy() while the page spawns', () => {
  const src = url('../__fixtures__/counter.ts');
  const replace = (k: Kernel, id: string): void => {
    void k.stop(id);
    k.spawn({ id, src });
  };
  let n = 0;
  const cases: { does: string; act: (k: Kernel, id: string) => void; always?: true }[] = [
    { does: 'replaces the next one', act: (k) => replace(k, 'B') },
    { does: 'replaces the last one', act: (k) => replace(k, 'C') },
    { does: 'replaces the one that stopped', act: (k) => replace(k, 'A') },
    { does: 'spawns another', act: (k) => void k.spawn({ id: 'new', src }) },
    { does: 'spawns into a pool', act: (k) => void k.spawn({ id: 'new', src, pool: 'p' }) },
    {
      does: 'calls destroy(), then spawns another',
      act: (k) => {
        void k.destroy();
        k.spawn({ id: 'B', src });
      },
    },
    {
      does: 'spawns another for each that stops',
      act: (k) => void k.spawn({ id: `new ${++n}`, src }),
      always: true,
    },
    { does: 'replaces each that stops', act: replace, always: true },
  ];

  it.each(cases)('a listener $does: nothing is left', async ({ act, always }) => {
    const { kernel } = await setup();
    await kernel.stop('S');
    kernel.spawn({ id: 'A', src });
    kernel.spawn({ id: 'B', src, pool: 'p' });
    kernel.spawn({ id: 'C', src, pool: 'p' });
    await vi.waitUntil(() => kernel.isolates().every((i) => i.state === 'running'), {
      timeout: 5000,
    });
    const error = vi.spyOn(console, 'error');
    let acted = 0;
    kernel.on('isolate:state', (e) => {
      if (e.state !== 'stopped' || (!always && e.id !== 'A') || (!always && acted > 0)) return;
      acted++;
      act(kernel, e.id);
    });
    await kernel.destroy();
    expect(acted).toBeGreaterThan(0);
    expect(kernel.isolates()).toEqual([]);
    expect(kernel.debug.workers()).toEqual({ live: 0, pools: {} });
    // A worker that waited for an old one would start now.
    await new Promise((r) => setTimeout(r, 100));
    expect(kernel.debug.workers()).toEqual({ live: 0, pools: {} });
    // A listener that throws is logged: none of these calls is refused.
    expect(error).not.toHaveBeenCalled();
    error.mockRestore();
  });

  it('spawned while the isolates shut down: it ends with the bus, and its surface goes', async () => {
    const { kernel } = await setup();
    const surface = document.createElement('div');
    const done = kernel.destroy();
    await new Promise((r) => setTimeout(r, STOP_MS / 4));
    kernel.spawn({ id: 'late', src, surface });
    expect(surface.childElementCount).toBe(1);
    await done;
    expect(kernel.isolates()).toEqual([]);
    expect(kernel.debug.workers().live).toBe(0);
    expect(surface.childElementCount).toBe(0);
  });
});
