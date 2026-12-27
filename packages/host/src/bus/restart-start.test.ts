// Where the host's own subscriptions, and an isolate that answers requests,
// start after a bus restart (ADR 0007, step 3), on the real bus worker. The
// isolates' subscriptions are in e2e/bus-restart.spec.ts, in three browsers.
import { afterEach, describe, expect, it, vi } from 'vitest';
import list, { go, out, page, saved, type Page } from '../__fixtures__/respond-contracts';
import { createKernel, type Kernel } from '../index';

const url = (path: string): string => new URL(path, import.meta.url).href;
const worker = (path: string): string => `${url(path)}?worker_file&type=module`;

const kernels: Kernel[] = [];
afterEach(async () => {
  await Promise.all(kernels.splice(0).map((k) => k.destroy()));
  // The persistent topic lives in this origin's OPFS: start every test empty.
  const origin = await navigator.storage.getDirectory();
  await vi.waitUntil(() =>
    origin.removeEntry('isoloop', { recursive: true }).then(
      () => true,
      (e: unknown) => e instanceof DOMException && e.name === 'NotFoundError',
    ),
  );
});

const setup = (): Kernel => {
  const kernel = createKernel({
    contracts: { url: url('../__fixtures__/respond-contracts.ts'), list },
    workers: {
      isolateBootstrap: worker('../../../runtime/src/bootstrap.ts'),
      bus: worker('../../../bus/src/worker.ts'),
    },
    supervisor: { backoff: { initialMs: 50 } },
  });
  kernels.push(kernel);
  return kernel;
};
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
/** Subscribes the host to the persistent topic; returns the `n`s it got. */
const read = (kernel: Kernel, from: 'earliest' | 'latest' = 'earliest'): number[] => {
  const got: number[] = [];
  kernel.subscribe(saved, (r: { value: Page }) => got.push(r.value.n), { from });
  return got;
};
const send = (kernel: Kernel, ...ns: number[]): Promise<unknown> =>
  Promise.all(ns.map((n) => kernel.publish(saved, { n })));

/** A kernel whose first host subscription read 1 and 2, and committed them. */
const reader = async () => {
  const kernel = setup();
  const got = read(kernel);
  await send(kernel, 1, 2);
  await vi.waitFor(() => expect(got).toEqual([1, 2]));
  // Past the commit interval.
  await sleep(300);
  return { kernel, got };
};

describe('a host subscription to a persistent topic', () => {
  it('that was running goes on after its commit', async () => {
    const { kernel, got } = await reader();
    kernel.debug.crashBus();
    await send(kernel, 3);
    await vi.waitFor(() => expect(got).toEqual([1, 2, 3]));
  });

  // Host connections have the same ids on every page load, so the commit of
  // an earlier page's subscription is under the id of this one.
  it.each([false, true])(
    'that no bus answered yet starts at its `from` (bus restart: %s)',
    async (restart) => {
      const { kernel: before } = await reader();
      await before.destroy();
      const kernel = setup();
      const got = read(kernel);
      if (restart) kernel.debug.crashBus();
      await send(kernel, 3);
      await vi.waitFor(() => expect(got.at(-1)).toBe(3));
      expect(got).toEqual([1, 2, 3]);
    },
  );

  // The page can't tell whether the old bus had it, so it takes the earlier start.
  it.each([
    ['before the crash counts as running: after the earlier commit', false, [3, 4]],
    ['while no bus runs is new: at its `from`', true, [4]],
  ])('from latest, made %s', async (_, down, want) => {
    // One publish before the subscribe in both kernels, so both subscriptions have the same id.
    const before = setup();
    await send(before, 1);
    const earlier = read(before);
    await send(before, 2);
    await vi.waitFor(() => expect(earlier).toEqual([1, 2]));
    await sleep(300);
    await before.destroy();
    const kernel = setup();
    await send(kernel, 3);
    const ready = new Promise<void>((done) => {
      kernel.on('bus:restart', () => done());
    });
    if (down) kernel.debug.crashBus();
    const got = read(kernel, 'latest');
    if (!down) kernel.debug.crashBus();
    await ready;
    // The new bus has it by then.
    await sleep(500);
    await send(kernel, 4);
    await vi.waitFor(() => expect(got.at(-1)).toBe(4));
    expect(got).toEqual(want);
  });
});

describe('an isolate that answers requests on a memory topic, from latest', () => {
  it('answers a request made while the bus restarts', async () => {
    const kernel = setup();
    const outcomes: unknown[] = [];
    kernel.subscribe(out, (r) => outcomes.push(r.value));
    const spawn = (id: string, mode: string) =>
      kernel.spawn({
        id,
        src: url('../__fixtures__/respond-isolate.ts'),
        config: { mode },
        grants: { publish: ['*'], subscribe: ['*'] },
      });
    // The caller first: its port, and so its request, reach the new bus first.
    spawn('caller', 'caller');
    await vi.waitUntil(() => outcomes.length === 1);
    spawn('R', 'responder');
    await vi.waitFor(async () => {
      expect(await kernel.request(page, { n: 0 }, { timeoutMs: 200 })).toEqual({ n: 0, by: 'R' });
    });
    kernel.debug.crashBus();
    expect(await kernel.request(page, { n: 1 }, { timeoutMs: 5000 })).toEqual({ n: 1, by: 'R' });

    // The caller's own request, sent again on its port.
    kernel.debug.crashBus();
    await kernel.publish(go, 2);
    await vi.waitFor(
      () => expect(outcomes.at(-1)).toEqual({ n: 2, ok: true, reply: { n: 2, by: 'R' } }),
      5000,
    );
  });
});
