// A record that any member of a suspended pool watches wakes the pool, the
// member that finished shutting down last included (#844; ADR 0023, point 42),
// on the real runtime and bus worker.
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BusMetrics } from '@isoloop/protocol';
import list, { count, items, notes } from '../__fixtures__/contracts';
import { SLEEP, type SleeperConfig } from '../__fixtures__/pool-sleeper';
import respondList, { page } from '../__fixtures__/respond-contracts';
import { createKernel, type Kernel } from '../index';

const url = (path: string): string => new URL(path, import.meta.url).href;
const worker = (path: string): string => `${url(path)}?worker_file&type=module`;

const kernels: Kernel[] = [];
afterEach(async () => {
  await Promise.all(kernels.splice(0).map((k) => k.destroy()));
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

const until = (fn: () => boolean) => vi.waitUntil(fn, { timeout: 8000, interval: 10 });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Long enough for a woken pool to start: a record that wakes nobody is given this. */
const QUIET_MS = 500;
/** How long a topic's snapshot map outlives its last watch when nobody sleeps on it. */
const SNAPSHOT_GRACE_MS = 5000;

type Opts = SleeperConfig & { surface?: Element };
type Sent = { t: string; id: string; hub: boolean; p: Record<string, unknown> };

/** What the host sends the bus worker about connections, in order. The spy calls through. */
function wire() {
  const post = vi.spyOn(Worker.prototype, 'postMessage');
  return {
    sent: (): Sent[] =>
      post.mock.calls.flatMap(([m]: unknown[]): Sent[] => {
        const t: unknown = Reflect.get(Object(m), 't');
        const p: unknown = Reflect.get(Object(m), 'p');
        if ((t !== 'attach' && t !== 'detach') || typeof p !== 'object' || p === null) return [];
        const id = String(Reflect.get(p, 'isolateId'));
        if (id.startsWith('isoloop:') && !id.startsWith('isoloop:hub:')) return [];
        return [{ t, id, hub: id.startsWith('isoloop:hub:'), p: { ...p } }];
      }),
    /** The worker that was sent `id`'s first `init`. */
    workerOf: (id: string): Worker => {
      const i = post.mock.calls.findIndex(
        ([m]: unknown[]) =>
          Reflect.get(Object(m), 't') === 'init' && Reflect.get(Object(m), 'isolate') === id,
      );
      const w: unknown = post.mock.contexts[i];
      if (!(w instanceof Worker)) throw new Error(`"${id}" was sent no init`);
      return w;
    },
  };
}

function setup(o: { initialMs?: number; contracts?: string } = {}) {
  const kernel = createKernel({
    contracts: { url: o.contracts ?? url('../__fixtures__/contracts.ts'), list },
    workers: {
      isolateBootstrap: worker('../../../runtime/src/bootstrap.ts'),
      bus: worker('../../../bus/src/worker.ts'),
    },
    supervisor: { backoff: { initialMs: o.initialMs ?? 50 } },
  });
  kernels.push(kernel);
  const states: Record<string, string[]> = {};
  kernel.on('isolate:state', (e) => (states[e.id] ??= []).push(e.state));
  const crashes: string[] = [];
  kernel.on('isolate:crash', (e) => crashes.push(`${e.id} ${e.reason}`));
  let busReady = 0;
  kernel.on('bus:ready', () => busReady++);
  let metrics: BusMetrics | undefined;
  kernel.on('bus:metrics', (m) => {
    metrics = m;
  });
  const heard = new Set<string>();
  kernel.subscribe(notes, (r) => void heard.add(r.value), { from: 'earliest' });

  const ids: string[] = [];
  /** Spawns the members of the pool `p`; `keys` defaults to one named after the member. */
  const spawn = (members: Record<string, Opts>): void => {
    for (const [id, { surface, ...config }] of Object.entries(members)) {
      ids.push(id);
      kernel.spawn({
        id,
        src: url('../__fixtures__/pool-sleeper.ts'),
        pool: 'p',
        grants: { publish: ['*'], subscribe: ['*'] },
        suspend: { whenIdle: { afterMs: 200 } },
        config: { keys: [id], ...config },
        ...(surface ? { surface } : {}),
      });
    }
  };
  const state = (id: string) => kernel.isolates().find((s) => s.id === id)?.state;
  const all = (want: string) => ids.every((id) => state(id) === want);
  const starts = (id: string) => (states[id] ?? []).filter((s) => s === 'loading').length;
  let n = 0;
  /** Publishes a new value under `key`; returns how `id` reports it. */
  const put = async (key: string): Promise<(id: string) => string> => {
    const value = ++n;
    await kernel.publish(items, { n: value }, { key });
    return (id) => `${id} ${key}=${value}`;
  };
  /** Publishes under `key` until `id` reports it: its watch is then in place. */
  const reaches = async (key: string, id = key): Promise<void> => {
    const line = await put(key);
    await until(() => heard.has(line(id)));
  };
  /** Lets every member sleep, and waits until the pool's worker has ended. */
  const asleep = async (): Promise<void> => {
    await kernel.publish(count, SLEEP);
    await until(() => all('suspended'));
    await until(() => kernel.debug.workers().live === 0);
  };
  /** A record under `key` starts no worker. */
  const wakesNobody = async (key: string): Promise<void> => {
    const before = JSON.stringify(states);
    await put(key);
    await sleep(QUIET_MS);
    expect(JSON.stringify(states)).toBe(before);
  };
  return {
    kernel,
    states,
    crashes,
    heard,
    spawn,
    state,
    all,
    starts,
    put,
    reaches,
    asleep,
    wakesNobody,
    busReady: () => busReady,
    itemsWatch: () => metrics?.topics.find((t) => t.topic === items.name)?.watch,
    hubs: () => (metrics?.ports ?? []).filter((r) => r.hub !== undefined).length,
  };
}

describe('a suspended pool is woken by a record that a member watches', () => {
  it('a pool of one that watches every key: it wakes, sleeps and wakes again', async () => {
    const { spawn, reaches, asleep, starts, all } = setup();
    spawn({ A: { keys: undefined } });
    await reaches('k', 'A');
    for (const round of [2, 3]) {
      // oxlint-disable no-await-in-loop -- one after the other
      await asleep();
      await reaches('k', 'A');
      await until(() => all('running'));
      // oxlint-enable no-await-in-loop
      expect(starts('A')).toBe(round);
    }
  });

  it.each([
    ['two', { A: {}, B: {} }],
    ['three', { A: {}, B: {}, C: {} }],
    ['two, the first shutting down last', { A: { stopMs: 300 }, B: {} }],
    ['two, the first never finishing its shutdown', { A: { stopMs: -1 }, B: {} }],
  ] satisfies [string, Record<string, Opts>][])(
    'a pool of %s: each member’s key wakes all of it, and another key nobody',
    async (_name, members) => {
      const { spawn, reaches, asleep, wakesNobody, all, starts, crashes } = setup();
      spawn(members);
      const ids = Object.keys(members);
      for (const id of ids) {
        // oxlint-disable no-await-in-loop -- one after the other
        for (const each of ids) await reaches(each);
        await asleep();
        await wakesNobody('nobody’s');
        await reaches(id);
        await until(() => all('running'));
        // oxlint-enable no-await-in-loop
      }
      for (const id of ids) expect(starts(id)).toBe(1 + ids.length);
      expect(crashes).toEqual([]);
    },
  );

  it('its last member is visual: records don’t wake that one, and its topic keeps its snapshot map', async () => {
    const { spawn, reaches, asleep, wakesNobody, itemsWatch, hubs } = setup();
    const surface = document.createElement('div');
    surface.style.height = '20px';
    document.body.append(surface);
    spawn({ A: { read: 'none' }, V: { surface, stopMs: 300 } });
    await reaches('V');
    surface.style.display = 'none';
    await asleep();
    await wakesNobody('V');
    // Past the grace, with a second for the next metrics.
    await sleep(SNAPSHOT_GRACE_MS + 1500);
    expect(itemsWatch()?.snapshotKeys).toBe(1);
    expect(hubs()).toBe(0);
  });

  it('a last member that subscribes wakes it as well', async () => {
    const { spawn, reaches, asleep, all } = setup();
    spawn({ A: { read: 'none' }, B: { read: 'subscribe', stopMs: 200 } });
    await reaches('k', 'B');
    await asleep();
    await reaches('k', 'B');
    await until(() => all('running'));
  });
});

it('a request wakes a suspended pool whose members are the topic’s group', async () => {
  const kernel = createKernel({
    contracts: { url: url('../__fixtures__/respond-contracts.ts'), list: respondList },
    workers: {
      isolateBootstrap: worker('../../../runtime/src/bootstrap.ts'),
      bus: worker('../../../bus/src/worker.ts'),
    },
  });
  kernels.push(kernel);
  for (const id of ['A', 'B']) {
    kernel.spawn({
      id,
      src: url('../__fixtures__/pool-sleeper.ts'),
      pool: 'p',
      grants: { publish: ['*'], subscribe: ['*'] },
      suspend: { whenIdle: { afterMs: 300 } },
      config: { read: 'answer' },
    });
  }
  await until(() => kernel.isolates().every((s) => s.state === 'suspended'));
  await until(() => kernel.debug.workers().live === 0);
  expect(await kernel.request(page, { n: 7 }, { timeoutMs: 5000 })).toMatchObject({ n: 7 });
});

describe('a member that no longer sleeps leaves nothing behind to wake its pool', () => {
  it.each(['A', 'B'])('%s is stopped while the pool sleeps', async (gone) => {
    const { kernel, spawn, reaches, asleep, wakesNobody, state } = setup();
    spawn({ A: {}, B: {} });
    await reaches('A');
    await reaches('B');
    await asleep();
    await kernel.stop(gone);
    await wakesNobody(gone);
    const other = gone === 'A' ? 'B' : 'A';
    await reaches(other);
    expect(state(other)).toBe('running');
    expect(state(gone)).toBeUndefined();
  });

  it('is restarted while the pool sleeps, and then stopped', async () => {
    const { kernel, spawn, reaches, asleep, wakesNobody, state } = setup();
    spawn({ A: {}, B: {} });
    await reaches('A');
    await reaches('B');
    await asleep();
    await kernel.restart('B');
    await until(() => state('B') === 'running');
    await reaches('B');
    await kernel.stop('B');
    await wakesNobody('B');
    expect(state('A')).toBe('suspended');
  });
});

describe('a pool started again, or whose bus restarts, keeps its watches', () => {
  it.each([
    ['kernel.resume()', (k: Kernel): void => void k.resume('A')],
    ['kernel.restart()', (k: Kernel): void => void k.restart('A')],
    ['a bus restart', (k: Kernel): void => k.debug.crashBus()],
  ])('by %s while its last member shuts down', async (_name, act) => {
    const { sent } = wire();
    const { kernel, spawn, reaches, asleep, all, starts } = setup();
    spawn({ A: { stopMs: 500 } });
    await reaches('A');
    await kernel.publish(count, SLEEP);
    await until(() => all('suspended'));
    await sleep(50);
    act(kernel);
    await until(() => all('running'));
    expect(starts('A')).toBe(2);
    await reaches('A'); // the old hub's end didn't take the new one's watches
    const hubs = sent().filter((s) => s.hub);
    const ended = hubs.findIndex((s) => s.t === 'detach');
    const next = hubs.findIndex((s) => s.id !== hubs[0]?.id);
    // A bus that is down is sent no detach.
    if (ended >= 0) expect(ended).toBeLessThan(next);
    await asleep();
    await reaches('A');
    expect(starts('A')).toBe(3);
  });

  it('the bus restarts while the pool is awake: once asleep, the last member’s key wakes it', async () => {
    const { kernel, spawn, reaches, asleep, all, busReady } = setup();
    spawn({ A: {}, B: { stopMs: 200 } });
    await reaches('A');
    await reaches('B');
    kernel.debug.crashBus();
    await until(() => busReady() === 2);
    await reaches('A');
    await reaches('B');
    await asleep();
    await reaches('B');
    await until(() => all('running'));
  });

  it('the bus restarts while the pool sleeps: the pool wakes', async () => {
    const { kernel, spawn, reaches, asleep, all, busReady } = setup();
    spawn({ A: {}, B: {} });
    await reaches('A');
    await reaches('B');
    await asleep();
    kernel.debug.crashBus();
    await until(() => busReady() === 2 && all('running'));
    await reaches('B');
  });

  it('the bus is down until the pool is asleep: the pool wakes with it, and sleeps and wakes as usual', async () => {
    // The first restart comes after the pool's shutdown, which ends within 1 s.
    const { kernel, spawn, reaches, asleep, all, busReady } = setup({ initialMs: 1500 });
    spawn({ A: {}, B: { stopMs: 200 } });
    await reaches('A');
    await reaches('B');
    await kernel.publish(count, SLEEP);
    await until(() => all('suspended'));
    kernel.debug.crashBus();
    await until(() => kernel.debug.workers().live === 0);
    expect(busReady()).toBe(1);
    await until(() => busReady() === 2 && all('running'));
    await reaches('B');
    await asleep();
    await reaches('B');
  });
});

describe('what the bus is told when a pool’s worker ends', () => {
  it('each member’s detach comes before its hub’s, which is plain and sent once', async () => {
    const { sent } = wire();
    const { spawn, reaches, asleep } = setup();
    spawn({ A: {}, B: { stopMs: 200 } });
    await reaches('A');
    await reaches('B');
    await asleep();
    const hub = sent().find((s) => s.hub)?.id;
    const asleepNow = { keepOffsets: true, wake: true, suspended: true };
    expect(
      sent()
        .filter((s) => s.t === 'detach')
        .map((s) => s.p),
    ).toEqual([
      { isolateId: 'A', ...asleepNow },
      { isolateId: 'B', ...asleepNow },
      { isolateId: hub, keepOffsets: true },
    ]);
  });

  it('both come in the task that ends the last member, before anything waiting for it runs', async () => {
    const { sent, workerOf } = wire();
    const { kernel, spawn, reaches, all } = setup();
    spawn({ A: { stopMs: -1 } });
    await reaches('A');
    await kernel.publish(count, SLEEP);
    await until(() => all('suspended'));
    const detached = () => sent().filter((s) => s.t === 'detach');
    expect(detached()).toEqual([]);
    const bye = new MessageEvent('message', { data: { v: 1, t: 'bye', isolate: 'A', p: {} } });
    workerOf('A').dispatchEvent(bye);
    // Nothing awaited since: a microtask or a timer would be too late.
    expect(detached().map((s) => s.hub)).toEqual([false, true]);
    expect(kernel.debug.workers()).toEqual({ live: 0, pools: {} });
  });
});

it('a bus that takes longer to start than the pool takes to fall idle: it sleeps once its watches are in place (#845)', async () => {
  const contracts = JSON.stringify(url('../__fixtures__/contracts.ts'));
  const slow = `export * from ${contracts}; export { default } from ${contracts};
    await new Promise((r) => setTimeout(r, 1500));`;
  const { kernel, busReady } = setup({
    contracts: URL.createObjectURL(new Blob([slow], { type: 'text/javascript' })),
  });
  const before: string[] = [];
  kernel.on('isolate:state', (e) => {
    if (e.state === 'suspended' && busReady() === 0) before.push(e.id);
  });
  for (const id of ['A', 'B'])
    kernel.spawn({
      id,
      src: url('../__fixtures__/pool-watcher.ts'),
      pool: 'p',
      grants: { publish: ['*'], subscribe: ['*'] },
      suspend: { whenIdle: { afterMs: 200 } },
    });
  await until(() => kernel.isolates().every((s) => s.state === 'suspended'));
  await until(() => busReady() === 1 && kernel.debug.workers().live === 0);
  expect(before).toEqual([]);
  await kernel.publish(items, { n: 1 }, { key: 'k' });
  await until(() => kernel.isolates().every((s) => s.state === 'running'));
});
