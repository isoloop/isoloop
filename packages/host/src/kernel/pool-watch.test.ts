// Pool members' watches through their worker's hub (ADR 0023, points 35 to
// 44), on the real runtime and bus worker: one bus watch for the pool and one
// view per change, each member's own keys, values frozen, a slow member
// skipped, restarts of a member and of the bus, a member moved to another
// pool, and a refused member.
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BusMetrics } from '@isoloop/protocol';
import list, { items, report } from '../__fixtures__/contracts';
import { claimPools, createKernel, type Kernel, type KernelEvents } from '../index';

const worker = (path: string): string =>
  `${new URL(path, import.meta.url).href}?worker_file&type=module`;
const src = new URL('../__fixtures__/pool-watcher.ts', import.meta.url).href;

type Seen = {
  id: string;
  calls?: number;
  entries?: [string | null, number][];
  frozen?: boolean;
  mutateThrew?: boolean;
  mapFrozen?: boolean;
  mapMutateThrew?: boolean;
  mapY?: number;
};

const kernels: Kernel[] = [];
afterEach(async () => {
  await Promise.all(kernels.splice(0).map((k) => k.destroy()));
});

function setup() {
  const kernel = createKernel({
    contracts: { url: new URL('../__fixtures__/contracts.ts', import.meta.url).href, list },
    workers: {
      isolateBootstrap: worker('../../../runtime/src/bootstrap.ts'),
      bus: worker('../../../bus/src/worker.ts'),
    },
    supervisor: { backoff: { initialMs: 50 } },
  });
  kernels.push(kernel);
  const reports: Seen[] = [];
  kernel.subscribe(report, (r) => reports.push(r.value), { from: 'earliest' });
  const log = <E extends keyof KernelEvents>(e: E): KernelEvents[E][] => {
    const got: KernelEvents[E][] = [];
    kernel.on(e, (x) => got.push(x));
    return got;
  };
  let metrics: BusMetrics | undefined;
  kernel.on('bus:metrics', (m) => {
    metrics = m;
  });
  const itemsWatch = () => metrics?.topics.find((t) => t.topic === items.name)?.watch;
  const last = (id: string): Seen | undefined => {
    for (let i = reports.length - 1; i >= 0; i--) if (reports[i]?.id === id) return reports[i];
    return undefined;
  };
  const valueOf = (id: string, key: string): number | undefined =>
    last(id)?.entries?.find(([k]) => k === key)?.[1];
  return { kernel, reports, log, itemsWatch, last, valueOf };
}

const ALL = { publish: ['*'], subscribe: ['*'] };

describe('pool members’ watches through the hub (ADR 0023, point 35)', () => {
  it('share one bus watch, and each member gets only its own keys', async () => {
    const { kernel, log, itemsWatch, last } = setup();
    const ready = log('isolate:ready');
    kernel.spawn({ id: 'A', src, grants: ALL, pool: 'p', config: { keys: ['a'] } });
    kernel.spawn({ id: 'B', src, grants: ALL, pool: 'p', config: { keys: ['b'] } });
    await vi.waitUntil(() => ready.length === 2, { timeout: 5000 });
    await kernel.publish(items, { n: 1 }, { key: 'a' });
    await kernel.publish(items, { n: 2 }, { key: 'b' });
    await vi.waitUntil(() => last('A')?.entries?.length === 1 && last('B')?.entries?.length === 1, {
      timeout: 3000,
    });
    expect(last('A')?.entries).toEqual([['a', 1]]);
    expect(last('B')?.entries).toEqual([['b', 2]]);
    // One watch on the bus for the pool, with both members in it.
    await vi.waitUntil(() => itemsWatch()?.members === 2, { timeout: 3000 });
    expect(itemsWatch()?.watches).toBe(1);
  });

  it('builds one view per change for the pool, however many members read it', async () => {
    const { kernel, log, itemsWatch, valueOf } = setup();
    const ready = log('isolate:ready');
    kernel.spawn({ id: 'A', src, grants: ALL, pool: 'p' });
    kernel.spawn({ id: 'B', src, grants: ALL, pool: 'p' });
    await vi.waitUntil(() => ready.length === 2, { timeout: 5000 });
    await vi.waitUntil(() => itemsWatch()?.members === 2, { timeout: 3000 });
    const before = itemsWatch()?.values ?? 0;
    for (let n = 1; n <= 3; n++) {
      // oxlint-disable-next-line no-await-in-loop -- one change per view, so each is counted on its own
      await kernel.publish(items, { n }, { key: 'k' });
      // oxlint-disable-next-line no-await-in-loop -- both members read the change before the next
      await vi.waitUntil(() => valueOf('A', 'k') === n && valueOf('B', 'k') === n, {
        timeout: 3000,
      });
    }
    // A watch per member would count each value twice.
    await vi.waitUntil(() => (itemsWatch()?.values ?? 0) - before === 3, { timeout: 3000 });
    expect(itemsWatch()?.watches).toBe(1);
  });

  it('freezes the values in a pool, so a member can’t change what another reads (point 40)', async () => {
    const { kernel, log, last } = setup();
    const ready = log('isolate:ready');
    kernel.spawn({ id: 'A', src, grants: ALL, pool: 'p', config: { mutate: true } });
    kernel.spawn({ id: 'B', src, grants: ALL, pool: 'p' });
    // An own worker without dev keeps W1's unfrozen values (point 6).
    kernel.spawn({ id: 'C', src, grants: ALL, config: { mutate: true } });
    await vi.waitUntil(() => ready.length === 3, { timeout: 5000 });
    await kernel.publish(items, { n: 7 }, { key: 'a' });
    await vi.waitUntil(() => last('A')?.frozen !== undefined && last('C')?.frozen !== undefined, {
      timeout: 3000,
    });
    expect(last('A')).toMatchObject({ frozen: true, mutateThrew: true });
    expect(last('C')).toMatchObject({ frozen: false, mutateThrew: false });
    // B, in A's pool, still reads 7.
    await vi.waitUntil(() => last('B')?.entries?.length === 1, { timeout: 3000 });
    expect(last('B')?.entries).toEqual([['a', 7]]);
  });

  it('freezes what a `Map` in a value holds, so a member can’t change it for another (point 40)', async () => {
    const { kernel, log, last } = setup();
    const ready = log('isolate:ready');
    kernel.spawn({
      id: 'A',
      src,
      grants: ALL,
      pool: 'p',
      config: { keys: ['a'], mutateMap: true },
    });
    kernel.spawn({ id: 'B', src, grants: ALL, pool: 'p' });
    await vi.waitUntil(() => ready.length === 2, { timeout: 5000 });
    await kernel.publish(items, { n: 1, m: new Map([['x', { y: 1 }]]) }, { key: 'a' });
    await vi.waitUntil(() => last('A')?.mapFrozen !== undefined, { timeout: 3000 });
    expect(last('A')).toMatchObject({ mapFrozen: true, mapMutateThrew: true });
    // A later view gives B the same `a` value: what A tried to change is as it was.
    await kernel.publish(items, { n: 2 }, { key: 'b' });
    await vi.waitUntil(() => last('B')?.entries?.length === 2, { timeout: 3000 });
    expect(last('B')?.mapY).toBe(1);
  });

  it('skips a member that doesn’t settle; the others keep getting views (point 39)', async () => {
    const { kernel, log, valueOf, itemsWatch } = setup();
    const ready = log('isolate:ready');
    kernel.spawn({ id: 'S', src, grants: ALL, pool: 'p', config: { slow: true } });
    kernel.spawn({ id: 'A', src, grants: ALL, pool: 'p' });
    await vi.waitUntil(() => ready.length === 2, { timeout: 5000 });
    // Both through the hub: one bus watch, two members.
    await vi.waitUntil(() => itemsWatch()?.members === 2, { timeout: 3000 });
    expect(itemsWatch()?.watches).toBe(1);
    for (let n = 1; n <= 5; n++) {
      // oxlint-disable-next-line no-await-in-loop -- one view at a time, so the slow member is busy for each
      await kernel.publish(items, { n }, { key: 'k' });
      // oxlint-disable-next-line no-await-in-loop -- spaced past the deadline on purpose
      await new Promise((r) => setTimeout(r, 150));
    }
    await vi.waitUntil(() => valueOf('A', 'k') === 5, { timeout: 3000 });
  });

  it('a member restarted under the same name watches again as a new instance', async () => {
    const { kernel, log, itemsWatch, valueOf, reports } = setup();
    const ready = log('isolate:ready');
    kernel.spawn({ id: 'A', src, grants: ALL, pool: 'p' });
    kernel.spawn({ id: 'B', src, grants: ALL, pool: 'p' });
    await vi.waitUntil(() => ready.length === 2, { timeout: 5000 });
    await kernel.publish(items, { n: 1 }, { key: 'k' });
    await vi.waitUntil(() => valueOf('A', 'k') === 1 && valueOf('B', 'k') === 1, {
      timeout: 3000,
    });
    await kernel.restart('A');
    await vi.waitUntil(() => ready.length === 3, { timeout: 5000 });
    const before = reports.length;
    await kernel.publish(items, { n: 2 }, { key: 'k' });
    await vi.waitUntil(
      () => reports.slice(before).some((r) => r.id === 'A' && valueOf('A', 'k') === 2),
      { timeout: 3000 },
    );
    expect(valueOf('B', 'k')).toBe(2);
    // The old instance's join is gone: still two members on the bus.
    await vi.waitUntil(() => itemsWatch()?.members === 2, { timeout: 3000 });
    expect(itemsWatch()?.watches).toBe(1);
  });

  it('a stopped member leaves; the others keep their watch (point 38)', async () => {
    const { kernel, log, itemsWatch, valueOf } = setup();
    const ready = log('isolate:ready');
    kernel.spawn({ id: 'A', src, grants: ALL, pool: 'p' });
    kernel.spawn({ id: 'B', src, grants: ALL, pool: 'p' });
    await vi.waitUntil(() => ready.length === 2, { timeout: 5000 });
    await vi.waitUntil(() => itemsWatch()?.members === 2, { timeout: 3000 });
    await kernel.stop('A');
    await vi.waitUntil(() => itemsWatch()?.members === 1, { timeout: 3000 });
    await kernel.publish(items, { n: 3 }, { key: 'k' });
    await vi.waitUntil(() => valueOf('B', 'k') === 3, { timeout: 3000 });
  });

  it('a member moved to another pool, as the balancer moves it, watches through that pool’s hub', async () => {
    const { kernel, log, itemsWatch, valueOf, reports } = setup();
    const { spawn } = claimPools(kernel, 'balancer');
    const ready = log('isolate:ready');
    spawn({ id: 'A', src, grants: ALL, pool: 'balancer-1' });
    spawn({ id: 'B', src, grants: ALL, pool: 'balancer-1' });
    await vi.waitUntil(() => ready.length === 2, { timeout: 5000 });
    await vi.waitUntil(() => itemsWatch()?.members === 2, { timeout: 3000 });
    // The balancer's move, as `move` in packages/balancer/src/balancer/balancer.ts
    // does it: stop the member, then spawn it in the new pool through the claim.
    await kernel.stop('A');
    spawn({ id: 'A', src, grants: ALL, pool: 'balancer-2' });
    await vi.waitUntil(() => ready.length === 3, { timeout: 5000 });
    // One watch per pool's hub, with one member each.
    await vi.waitUntil(() => itemsWatch()?.watches === 2 && itemsWatch()?.members === 2, {
      timeout: 3000,
    });
    const before = reports.length;
    await kernel.publish(items, { n: 5 }, { key: 'k' });
    await vi.waitUntil(
      () =>
        reports.slice(before).some((r) => r.id === 'A') &&
        valueOf('A', 'k') === 5 &&
        valueOf('B', 'k') === 5,
      { timeout: 3000 },
    );
  });

  it('after a bus restart, the members join again and read on (point 44)', async () => {
    const { kernel, log, itemsWatch, valueOf } = setup();
    const ready = log('isolate:ready');
    const busReady = log('bus:ready');
    kernel.spawn({ id: 'A', src, grants: ALL, pool: 'p', config: { keys: ['a'] } });
    kernel.spawn({ id: 'B', src, grants: ALL, pool: 'p' });
    await vi.waitUntil(() => ready.length === 2 && busReady.length === 1, { timeout: 5000 });
    await kernel.publish(items, { n: 1 }, { key: 'a' });
    await vi.waitUntil(() => valueOf('A', 'a') === 1 && valueOf('B', 'a') === 1, {
      timeout: 3000,
    });
    kernel.debug.crashBus();
    await vi.waitUntil(() => busReady.length === 2, { timeout: 5000 });
    await kernel.publish(items, { n: 2 }, { key: 'a' });
    await vi.waitUntil(() => valueOf('A', 'a') === 2 && valueOf('B', 'a') === 2, {
      timeout: 5000,
    });
    await vi.waitUntil(() => itemsWatch()?.members === 2, { timeout: 3000 });
    expect(itemsWatch()?.watches).toBe(1);
  });

  it('a member without the grant gets the error alone; the others read on (point 43)', async () => {
    const { kernel, log, valueOf, itemsWatch } = setup();
    const ready = log('isolate:ready');
    const errors = log('isolate:error');
    kernel.spawn({
      id: 'X',
      src,
      grants: { publish: ['*'], subscribe: ['count.v1'] },
      pool: 'p',
    });
    kernel.spawn({ id: 'A', src, grants: ALL, pool: 'p' });
    await vi.waitUntil(() => ready.length === 2, { timeout: 5000 });
    await vi.waitUntil(() => errors.length > 0, { timeout: 3000 });
    expect(errors.every((e) => e.id === 'X')).toBe(true);
    expect(errors[0]?.message).toMatch(/forbidden|not allowed|grant/i);
    await kernel.publish(items, { n: 4 }, { key: 'k' });
    await vi.waitUntil(() => valueOf('A', 'k') === 4, { timeout: 3000 });
    // A read through the hub: one bus watch, and X's refused join isn't a member.
    await vi.waitUntil(() => itemsWatch()?.watches === 1 && itemsWatch()?.members === 1, {
      timeout: 3000,
    });
  });

  it('a suspended pool keeps its members’ joins, so a watched record wakes it (point 42)', async () => {
    const { kernel, log, valueOf, itemsWatch } = setup();
    const ready = log('isolate:ready');
    // Idle long enough for a metrics row (one a second) to show both members first.
    const idle = { whenIdle: { afterMs: 2000 } } as const;
    kernel.spawn({ id: 'A', src, grants: ALL, pool: 'p', suspend: idle, config: { keys: ['a'] } });
    kernel.spawn({ id: 'B', src, grants: ALL, pool: 'p', suspend: idle, config: { keys: ['b'] } });
    await vi.waitUntil(() => ready.length === 2, { timeout: 5000 });
    // Both through the hub before they sleep: one bus watch, two members.
    await vi.waitUntil(() => itemsWatch()?.members === 2, { timeout: 3000 });
    expect(itemsWatch()?.watches).toBe(1);
    const state = (id: string) => kernel.isolates().find((s) => s.id === id)?.state;
    await vi.waitUntil(() => state('A') === 'suspended' && state('B') === 'suspended', {
      timeout: 5000,
      interval: 20,
    });
    // A `leave` would have dropped A's join: then nothing would wake it.
    await kernel.publish(items, { n: 9 }, { key: 'a' });
    await vi.waitUntil(() => valueOf('A', 'a') === 9, { timeout: 5000 });
    expect(state('A')).toBe('running');
  });
});
