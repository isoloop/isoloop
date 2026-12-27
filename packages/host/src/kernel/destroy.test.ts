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
