// A pool's hub on the kernel (ADR 0023, points 35, 36, 42, 44), on the real
// runtime and bus worker: the port at pool start, a token per member
// instance, the hub detached at pool end, and rebound after a bus restart.
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BusMetrics } from '@isoloop/protocol';
import list from '../__fixtures__/contracts';
import { createKernel, type Kernel } from '../index';

const worker = (path: string): string =>
  `${new URL(path, import.meta.url).href}?worker_file&type=module`;
const src = new URL('../__fixtures__/bus-isolate.ts', import.meta.url).href;

const kernels: Kernel[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(kernels.splice(0).map((k) => k.destroy()));
});

type Sent = { to: Worker; t: string; isolate: unknown; p: Record<string, unknown> };

function setup() {
  // Calls through: it only records what the host sends, and to which worker.
  const post = vi.spyOn(Worker.prototype, 'postMessage');
  const sent = (): Sent[] =>
    post.mock.calls.flatMap((call, i): Sent[] => {
      const m: unknown = call[0];
      const to: unknown = post.mock.contexts[i];
      if (typeof m !== 'object' || m === null || !(to instanceof Worker)) return [];
      const t: unknown = Reflect.get(m, 't');
      const p: unknown = Reflect.get(m, 'p');
      if (typeof t !== 'string' || typeof p !== 'object' || p === null) return [];
      return [{ to, t, isolate: Reflect.get(m, 'isolate'), p: { ...p } }];
    });
  const kernel = createKernel({
    contracts: { url: new URL('../__fixtures__/contracts.ts', import.meta.url).href, list },
    workers: {
      isolateBootstrap: worker('../../../runtime/src/bootstrap.ts'),
      bus: worker('../../../bus/src/worker.ts'),
    },
    supervisor: { backoff: { initialMs: 50 } },
  });
  kernels.push(kernel);
  let metrics: BusMetrics | undefined;
  kernel.on('bus:metrics', (m) => {
    metrics = m;
  });
  const ready: string[] = [];
  kernel.on('isolate:ready', (e) => ready.push(e.id));
  const hubRows = (): NonNullable<BusMetrics['ports']> =>
    (metrics?.ports ?? []).filter((r) => r.hub !== undefined);
  const of = (t: string): Sent[] => sent().filter((s) => s.t === t);
  return { kernel, sent, of, ready, hubRows, metrics: () => metrics };
}

const ALL = { publish: ['*'], subscribe: ['*'] };

describe('a pool’s hub (ADR 0023, point 35)', () => {
  it('goes to a pool worker once, before its first init; an own worker gets none', async () => {
    const { kernel, sent, of, ready, hubRows } = setup();
    kernel.spawn({ id: 'A', src, grants: ALL, pool: 'p' });
    kernel.spawn({ id: 'B', src, grants: ALL, pool: 'p' });
    kernel.spawn({ id: 'C', src, grants: ALL });
    await vi.waitUntil(() => ready.length === 3, { timeout: 5000 });
    const hubs = of('hub');
    expect(hubs).toHaveLength(1);
    expect(hubs[0]?.p['pool']).toBe('p');
    expect(hubs[0]?.p['port']).toBeInstanceOf(MessagePort);
    expect(hubs[0]?.isolate).toBeUndefined();
    const poolWorker = hubs[0]?.to;
    const toPool = sent().filter((s) => s.to === poolWorker);
    expect(toPool[0]?.t).toBe('hub');
    expect(toPool[1]?.t).toBe('init');
    // C's own worker got its init and no hub.
    const cInit = of('init').find((s) => s.p['isolateId'] === 'C');
    expect(cInit?.to).not.toBe(poolWorker);
    // The bus's ports rows label the hub with its pool.
    await vi.waitUntil(() => hubRows().length === 1, { timeout: 3000 });
    expect(hubRows()[0]).toMatchObject({ hub: 'p' });
    expect(hubRows()[0]?.isolate).toMatch(/^isoloop:hub:p:\d+$/);
  });

  it('gives each member instance its own token; a restart under the same name gets a new one', async () => {
    const { kernel, of, ready } = setup();
    kernel.spawn({ id: 'A', src, grants: ALL, pool: 'p' });
    kernel.spawn({ id: 'B', src, grants: ALL, pool: 'p' });
    kernel.spawn({ id: 'C', src, grants: ALL });
    await vi.waitUntil(() => ready.length === 3, { timeout: 5000 });
    const tokenOf = (id: string): unknown[] =>
      of('init')
        .filter((s) => s.p['isolateId'] === id)
        .map((s) => s.p['token']);
    const [a1] = tokenOf('A');
    const [b1] = tokenOf('B');
    expect(typeof a1).toBe('string');
    expect(a1).not.toBe(b1);
    expect(tokenOf('C')).toEqual([undefined]);
    await kernel.restart('A');
    await vi.waitUntil(() => tokenOf('A').length === 2 && ready.length === 4, { timeout: 5000 });
    expect(tokenOf('A')[1]).not.toBe(a1);
  });

  it('is detached when the pool’s worker ends, and a pool started again gets a new hub', async () => {
    const { kernel, of, ready, hubRows } = setup();
    kernel.spawn({ id: 'A', src, grants: ALL, pool: 'p' });
    await vi.waitUntil(() => ready.length === 1, { timeout: 5000 });
    await vi.waitUntil(() => hubRows().length === 1, { timeout: 3000 });
    const first = hubRows()[0]?.isolate;
    // A's restart ends the pool's only member, so its worker and hub go too.
    await kernel.restart('A');
    await vi.waitUntil(() => ready.length === 2, { timeout: 5000 });
    expect(of('hub')).toHaveLength(2);
    await vi.waitUntil(() => hubRows().length === 1 && hubRows()[0]?.isolate !== first, {
      timeout: 3000,
    });
    await kernel.stop('A');
    await vi.waitUntil(() => hubRows().length === 0, { timeout: 3000 });
  });

  it('after a bus restart, the pool’s worker gets a new hub port, and members keep their tokens', async () => {
    const { kernel, sent, of, ready, hubRows } = setup();
    let busReady = 0;
    kernel.on('bus:ready', () => {
      busReady++;
    });
    kernel.spawn({ id: 'A', src, grants: ALL, pool: 'p' });
    await vi.waitUntil(() => ready.length === 1 && busReady === 1, { timeout: 5000 });
    const poolWorker = of('hub')[0]?.to;
    kernel.debug.crashBus();
    await vi.waitUntil(() => busReady === 2 && of('hub').length === 2, { timeout: 5000 });
    const again = of('hub')[1];
    expect(again?.to).toBe(poolWorker);
    expect(again?.p['reattach']).toBe(true);
    expect(again?.p['port']).toBeInstanceOf(MessagePort);
    // A was reattached as the same instance: no new init.
    expect(of('init').filter((s) => s.p['isolateId'] === 'A')).toHaveLength(1);
    expect(sent().some((s) => s.t === 'reattach' && s.isolate === 'A')).toBe(true);
    await vi.waitUntil(() => hubRows().length === 1, { timeout: 3000 });
  });
});
