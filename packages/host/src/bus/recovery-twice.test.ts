// The host's calls after the bus worker was started again twice, on the real
// bus worker: one that still used the first or second bus would go nowhere.
// Each holds for what was set up before the crashes and what is made after.
// The last test is about one restart: what a page finds right after the event.
import { afterEach, describe, expect, it, vi } from 'vitest';
import list, { go, page, told, type Answer, type Page } from '../__fixtures__/respond-contracts';
import { createKernel, type Kernel } from '../index';

const url = (path: string): string => new URL(path, import.meta.url).href;
const worker = (path: string): string => `${url(path)}?worker_file&type=module`;

const kernels: Kernel[] = [];
afterEach(async () => {
  await Promise.all(kernels.splice(0).map((k) => k.destroy()));
});

const LONG = { timeout: 10_000 };

function setup() {
  const kernel = createKernel({
    contracts: { url: url('../__fixtures__/respond-contracts.ts'), list },
    workers: {
      isolateBootstrap: worker('../../../runtime/src/bootstrap.ts'),
      bus: worker('../../../bus/src/worker.ts'),
    },
    supervisor: { backoff: { initialMs: 50 } },
  });
  kernels.push(kernel);
  let ready = 0;
  kernel.on('bus:ready', () => ready++);
  /** Crashes the running bus twice, and returns once the third one is ready. */
  const restartTwice = async (): Promise<void> => {
    await vi.waitUntil(() => ready === 1, LONG);
    kernel.debug.crashBus();
    await vi.waitUntil(() => ready === 2, LONG);
    kernel.debug.crashBus();
    await vi.waitUntil(() => ready === 3, LONG);
  };
  return { kernel, restartTwice };
}

const by =
  (who: string) =>
  (v: Page): Answer => ({ n: v.n, by: who });

describe('after a second bus restart', () => {
  it('kernel.publish reaches kernel.subscribe', async () => {
    const { kernel, restartTwice } = setup();
    const old: number[] = [];
    kernel.subscribe(told, (r) => old.push(r.value));
    await restartTwice();
    const made: number[] = [];
    // Its subscribe and the publish travel on different ports, so either may arrive first.
    kernel.subscribe(told, (r) => made.push(r.value), { from: 'earliest' });
    await kernel.publish(told, 1);
    await kernel.publish(told, 2);
    await vi.waitUntil(() => old.includes(2) && made.includes(2), LONG);
    expect(old).toEqual([1, 2]);
    expect(made).toEqual([1, 2]);
  }, 40_000);

  it('kernel.request is answered by kernel.respond', async () => {
    const { kernel, restartTwice } = setup();
    const off = kernel.respond(page, by('old'));
    await restartTwice();
    expect(await kernel.request(page, { n: 1 }, { timeoutMs: 10_000 })).toEqual({
      n: 1,
      by: 'old',
    });
    off();
    kernel.respond(page, by('new'));
    expect(await kernel.request(page, { n: 2 }, { timeoutMs: 10_000 })).toEqual({
      n: 2,
      by: 'new',
    });
  }, 40_000);

  it('kernel.watch gets the current values', async () => {
    const { kernel, restartTwice } = setup();
    let old: unknown;
    let made: unknown;
    kernel.watch(told, (view) => {
      old = view.get(null);
    });
    await kernel.publish(told, 1);
    await vi.waitUntil(() => old === 1, LONG);
    await restartTwice();
    // On a topic of its own: watches on one topic share a watch at the bus.
    kernel.watch(go, (view) => {
      made = view.get(null);
    });
    await kernel.publish(told, 2);
    await kernel.publish(go, 3);
    await vi.waitFor(() => expect([old, made]).toEqual([2, 3]), LONG);
  }, 40_000);

  it('kernel.dropTopic gets its answer from the bus', async () => {
    const { kernel, restartTwice } = setup();
    await restartTwice();
    // The bus refuses a topic the contracts list; the host doesn't check it.
    await expect(kernel.dropTopic(told.name)).rejects.toMatchObject({ code: 'invalid' });
  }, 40_000);

  it('the inspection feed taps and reads records', async () => {
    const { kernel, restartTwice } = setup();
    const feed = kernel.inspect();
    const old: string[] = [];
    const made: string[] = [];
    feed.tap({ topics: [told.name] }, (r) => old.push(r.preview));
    await restartTwice();
    feed.tap({ topics: [told.name] }, (r) => made.push(r.preview));
    await kernel.publish(told, 7);
    await vi.waitUntil(() => old.length > 0 && made.length > 0, LONG);
    expect(old).toEqual(['7']);
    expect(made).toEqual(['7']);
    expect(await feed.records(told.name, { last: 1 })).toMatchObject([{ preview: '7' }]);
  }, 40_000);
});

describe('a bus restart, seen from a bus:restart listener that awaits', () => {
  // The kernel turns to its isolates in the same task as the event, so page
  // code that goes on after an `await` finds them dealt with.
  it("an isolate with onReset: 'restart' is no longer running", async () => {
    const { kernel } = setup();
    const state = (): string | undefined => kernel.isolates()[0]?.state;
    kernel.spawn({
      id: 'X',
      src: url('../__fixtures__/idle.ts'),
      grants: { publish: ['*'], subscribe: ['*'] },
      bus: { onReset: 'restart' },
    });
    await vi.waitUntil(() => state() === 'running', LONG);
    const seen: (string | undefined)[] = [];
    kernel.on('bus:restart', () => {
      seen.push(state());
      void Promise.resolve().then(() => seen.push(state()));
    });
    kernel.debug.crashBus();
    await vi.waitUntil(() => seen.length === 2, LONG);
    expect(seen).toEqual(['running', 'restarting']);
  }, 40_000);
});
