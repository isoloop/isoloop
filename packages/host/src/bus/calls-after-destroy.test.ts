// The host's calls around `kernel.destroy()` settle (#810), against the real
// bus worker.
import { expect, it, vi } from 'vitest';
import list, { count, saved } from '../__fixtures__/contracts';
import respondList, { page } from '../__fixtures__/respond-contracts';
import { BusError, createKernel } from '../index';

const worker = (path: string): string =>
  `${new URL(path, import.meta.url).href}?worker_file&type=module`;

/** What a call ended with: `'ok'`, or a `BusError`'s code. */
const ending = (p: Promise<unknown>): Promise<unknown> =>
  p.then(
    () => 'ok',
    (e: unknown) => (e instanceof BusError ? e.code : e),
  );

it.each(['a bus runs', 'none does'])(
  'made while %s, just before destroy() ends it, or afterwards: each rejects',
  async (when) => {
    const kernel = createKernel({
      contracts: { url: new URL('../__fixtures__/contracts.ts', import.meta.url).href, list },
      workers: {
        isolateBootstrap: worker('../../../runtime/src/bootstrap.ts'),
        bus: worker('../../../bus/src/worker.ts'),
      },
    });
    await kernel.publish(count, 0);
    if (when === 'none does') kernel.debug.crashBus();
    // No isolate to wait for, so the bus ends before it can answer.
    const before = [ending(kernel.publish(count, 1)), ending(kernel.dropTopic(saved.name))];
    await kernel.destroy();
    const after = [ending(kernel.publish(count, 2)), ending(kernel.dropTopic(saved.name))];
    expect(await Promise.all([...before, ...after])).toEqual(
      Array.from({ length: 4 }, () => 'bus_unavailable'),
    );
  },
);

it.each(['the bus runs', 'the bus is down'])(
  'a request that waits for its answer while %s rejects at destroy(), one made later has no responder',
  async (when) => {
    const kernel = createKernel({
      contracts: {
        url: new URL('../__fixtures__/respond-contracts.ts', import.meta.url).href,
        list: respondList,
      },
      workers: {
        isolateBootstrap: worker('../../../runtime/src/bootstrap.ts'),
        bus: worker('../../../bus/src/worker.ts'),
      },
    });
    let asked = 0;
    kernel.respond(page, () => {
      asked++;
      return new Promise(() => {}); // never answers
    });
    const ask = () => ending(kernel.request(page, { n: 1 }, { timeoutMs: 60_000 }));
    const waiting = [ask()];
    await vi.waitUntil(() => asked === 1, { timeout: 5000 });
    if (when === 'the bus is down') {
      kernel.debug.crashBus();
      waiting.push(ask());
    }
    await kernel.destroy();
    expect(await Promise.all(waiting)).toEqual(waiting.map(() => 'bus_unavailable'));
    expect(await ask()).toBe('no_responder');
  },
);
