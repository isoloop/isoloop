// Host calls whose value can't be copied to the bus worker (#738): only the
// call that carries it rejects, and nothing queued or held behind it is lost.
// An isolate's `grants` have no such call: `spawn` throws.
import { afterEach, describe, expect, it, vi } from 'vitest';
import list, { page, told, type Page } from '../__fixtures__/respond-contracts';
import baseList, { count, report, type Report } from '../__fixtures__/contracts';
import { BusError, createKernel, type Kernel, type KernelConfig } from '../index';

const worker = (path: string): string =>
  `${new URL(path, import.meta.url).href}?worker_file&type=module`;
const workers: KernelConfig['workers'] = {
  isolateBootstrap: worker('../__fixtures__/bus-bootstrap.ts'),
  bus: worker('../../../bus/src/worker.ts'),
};
const url = (path: string): string => new URL(path, import.meta.url).href;

const kernels: Kernel[] = [];
afterEach(async () => {
  await Promise.all(kernels.splice(0).map((k) => k.destroy()));
});

function setup(contracts: NonNullable<KernelConfig['contracts']>): Kernel {
  const kernel = createKernel({ contracts, workers, supervisor: { backoff: { initialMs: 50 } } });
  kernels.push(kernel);
  return kernel;
}
const respondKernel = (): Kernel =>
  setup({ url: url('../__fixtures__/respond-contracts.ts'), list });

/** A value structured clone refuses, passed where the topic's own type is asked for. */
const uncloneable: any = { n: -1, f() {} };
/** Any throw while copying counts, not only a `DataCloneError`. */
const throwing: any = {
  get n(): number {
    throw new RangeError('no copy');
  },
};

/** Throws a value `String()` throws on. */
const textless: any = {
  get n(): number {
    throw Object.create(null);
  },
};

/** What a call ended with: `'ok'`, a `BusError`'s code, or whatever else it rejected with. */
const ending = (p: Promise<unknown>): Promise<unknown> =>
  p.then(
    () => 'ok',
    (e: unknown) => (e instanceof BusError ? e.code : e),
  );

const answer = (v: Page): { n: number; by: string } => ({ n: v.n, by: 'host' });

describe("a host value that can't be copied to the bus worker", () => {
  it.each([
    ['a function in the value', uncloneable],
    ['a getter that throws', throwing],
    ['a getter that throws something with no text', textless],
  ])('%s: publish and request reject with not_encodable', async (_name, bad) => {
    const kernel = respondKernel();
    kernel.respond(page, answer);
    expect(await kernel.request(page, { n: 1 })).toEqual({ n: 1, by: 'host' });
    const calls = [
      kernel.publish(told, bad),
      kernel.publish(told, 1),
      kernel.request(page, bad),
      kernel.request(page, { n: 2 }),
    ];
    expect(await Promise.all(calls.map(ending))).toEqual([
      'not_encodable',
      'ok',
      'not_encodable',
      'ok',
    ]);
  });

  it('after one was published, a bus restart finishes and reattaches running isolates', async () => {
    const kernel = setup({ url: url('../__fixtures__/contracts.ts'), list: baseList });
    const reports: Report[] = [];
    kernel.subscribe(report, (r) => reports.push(r.value), { from: 'earliest' });
    const restarts: unknown[] = [];
    kernel.on('bus:restart', (e) => restarts.push(e));
    kernel.spawn({
      id: 'X',
      src: url('../__fixtures__/throws.ts'), // never imported by the test bootstrap
      grants: { publish: ['*'], subscribe: ['*'] },
      config: { topics: ['count.v1'] },
    });
    await vi.waitUntil(() => reports.length > 0, { timeout: 5000 });
    const code = await ending(kernel.publish(count, uncloneable));

    kernel.debug.crashBus();
    await vi.waitUntil(() => reports.at(-1)?.ports === 2, { timeout: 5000 });
    expect(restarts).toEqual([{ restarts: 1 }]);
    expect(code).toBe('not_encodable');
  });

  it('made while the bus restarts, only it rejects: what is queued behind it is sent', async () => {
    const kernel = respondKernel();
    await kernel.publish(told, 0);
    const restarts: unknown[] = [];
    kernel.on('bus:restart', (e) => restarts.push(e));
    const got: number[] = [];
    kernel.subscribe(told, (r) => got.push(r.value), { from: 'earliest' });

    kernel.debug.crashBus();
    const calls = [
      kernel.publish(told, uncloneable),
      kernel.publish(told, 1),
      kernel.publish(told, textless),
      kernel.publish(told, 2),
    ];
    expect(await Promise.all(calls.map(ending))).toEqual([
      'not_encodable',
      'ok',
      'not_encodable',
      'ok',
    ]);
    expect(restarts).toEqual([{ restarts: 1 }]);
    await vi.waitUntil(() => got.includes(2));
    expect(got.filter((n) => n > 0)).toEqual([1, 2]);
  });

  it('a value changed after it was sent, so that it no longer copies, rejects at the re-send', async () => {
    const kernel = respondKernel();
    const value: { n: number; f?: () => void } = { n: 1 };
    // It may answer the topic, so the request goes out, but it never does.
    kernel.spawn({
      id: 'silent',
      src: url('../__fixtures__/throws.ts'),
      grants: { publish: [], subscribe: ['respond.page.v1'] },
      config: { topics: [] },
    });
    // Sent to the first bus, then sent again to the next one.
    const pending = kernel.request(page, value, { timeoutMs: 10_000 });
    const behind = kernel.publish(told, 1);
    value.f = () => {};
    kernel.debug.crashBus();
    expect(await ending(pending)).toBe('not_encodable');
    expect(await ending(behind)).toBe('ok');
  });

  it('whose getter ends the bus and then throws: it rejects, and the restart finishes', async () => {
    const kernel = respondKernel();
    await kernel.publish(told, 0);
    const restarts: unknown[] = [];
    kernel.on('bus:restart', (e) => restarts.push(e));
    let ended = false;
    const value: any = {
      get n(): number {
        if (!ended) kernel.debug.crashBus();
        ended = true;
        throw new Error('no copy');
      },
    };
    const calls = [kernel.publish(told, value), kernel.publish(told, 1)];
    expect(await Promise.all(calls.map(ending))).toEqual(['not_encodable', 'ok']);
    expect(restarts).toEqual([{ restarts: 1 }]);
  });

  it("held for a responder's subscribe, only it rejects: the request behind it is answered", async () => {
    const kernel = respondKernel();
    kernel.respond(page, answer);
    const bad = [uncloneable, textless].map((v) =>
      ending(kernel.request(page, v, { timeoutMs: 3000 })),
    );
    const good = kernel.request(page, { n: 2 }, { timeoutMs: 3000 });
    expect(await Promise.all(bad)).toEqual(['not_encodable', 'not_encodable']);
    expect(await good).toEqual({ n: 2, by: 'host' });
  });

  it('held when off() is called, only it rejects: off() returns and the rest are sent', async () => {
    const kernel = respondKernel();
    await kernel.publish(told, 0);
    const got: number[] = [];
    kernel.subscribe(page, (r) => got.push(r.value.n), { from: 'earliest' });
    const off = kernel.respond(page, answer);
    const bad = kernel.request(page, uncloneable, { timeoutMs: 1000 });
    const good = kernel.request(page, { n: 2 }, { timeoutMs: 1000 });
    off();
    expect(await ending(bad)).toBe('not_encodable');
    await vi.waitUntil(() => got.includes(2));
    expect(await ending(good)).toBe('timeout');
  });
});

it("`spawn` throws when a bus runs and the isolate's `grants` can't be copied to it", async () => {
  const kernel = respondKernel();
  // Answered, so the bus worker runs.
  await kernel.publish(told, 0);
  const grants = { publish: [], subscribe: [], f() {} };
  expect(() => {
    kernel.spawn({ id: 'X', src: url('../__fixtures__/throws.ts'), grants });
  }).toThrow(expect.objectContaining({ name: 'DataCloneError' }));
});
