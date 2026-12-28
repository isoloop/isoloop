// A record that arrives while an isolate is being suspended wakes it (#812),
// and nothing else keeps it from sleeping.
import { afterEach, describe, expect, it, vi } from 'vitest';
import list, { count, items, notes } from '../__fixtures__/contracts';
import { createKernel, type Kernel } from '../index';

const url = (path: string): string => new URL(path, import.meta.url).href;
const worker = (path: string): string => `${url(path)}?worker_file&type=module`;

const kernels: Kernel[] = [];
afterEach(async () => {
  await Promise.all(kernels.splice(0).map((k) => k.destroy()));
});

const until = (fn: () => boolean) => vi.waitUntil(fn, { timeout: 8000, interval: 10 });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const IDLE_MS = 300;
/** Long enough for an isolate that is woken again and again to start several times. */
const WATCHED_MS = 3000;

type Opts = {
  failOn?: number;
  awake?: boolean;
  keep?: 'subscribe' | 'watch';
  state?: 'publish' | 'read';
  watch?: boolean;
  stopMs?: number;
  pool?: string;
};

function setup() {
  const kernel = createKernel({
    contracts: { url: url('../__fixtures__/contracts.ts'), list },
    workers: {
      isolateBootstrap: worker('../../../runtime/src/bootstrap.ts'),
      bus: worker('../../../bus/src/worker.ts'),
    },
    supervisor: { backoff: { initialMs: 50 } },
  });
  kernels.push(kernel);
  /** Each isolate's states, in order, and its crashes. */
  const states: Record<string, string[]> = {};
  const asleep: Record<string, () => void> = {};
  kernel.on('isolate:state', (e) => {
    (states[e.id] ??= []).push(e.state);
    if (e.state !== 'suspended') return;
    const once = asleep[e.id];
    delete asleep[e.id];
    once?.();
  });
  kernel.on('isolate:crash', (e) => (states[e.id] ??= []).push(`crash: ${e.reason}`));
  const heard: string[] = [];
  kernel.subscribe(notes, (r) => void heard.push(r.value), { from: 'earliest' });

  const spawn = (id: string, { pool, ...config }: Opts = {}) =>
    kernel.spawn({
      id,
      src: url('../__fixtures__/missed-wake.ts'),
      grants: { publish: ['*'], subscribe: ['*'] },
      suspend: { whenIdle: { afterMs: IDLE_MS } },
      config,
      ...(pool === undefined ? {} : { pool }),
    });
  /** Calls `fn` inside the next `isolate:state` event that says `id` is suspended. */
  const onAsleep = (id: string, fn: () => void) => void (asleep[id] = fn);
  const starts = (id: string) => (states[id] ?? []).filter((s) => s === 'loading').length;
  const state = (id: string) => kernel.isolates().find((s) => s.id === id)?.state;
  return { kernel, states, heard, spawn, onAsleep, starts, state };
}

describe('a record that arrives while an isolate is being suspended', () => {
  it('wakes it, once, and it sleeps again', async () => {
    const { kernel, states, heard, spawn, onAsleep, state } = setup();
    onAsleep('A', () => void kernel.publish(count, 1));
    spawn('A');
    await until(() => heard.includes('A 1'));
    await until(() => state('A') === 'suspended');
    await sleep(WATCHED_MS);
    const life = ['loading', 'running', 'suspended'];
    expect(states['A']).toEqual([...life, ...life]);
    expect(heard).toEqual(['A 1']);
  });

  it('wakes its whole pool, once, and every member keeps its worker', async () => {
    const { kernel, states, heard, spawn, onAsleep, state } = setup();
    onAsleep('B', () => void kernel.publish(count, 1));
    spawn('A', { pool: 'p' });
    spawn('B', { pool: 'p' });
    await until(() => heard.includes('A 1') && heard.includes('B 1'));
    await until(() => state('A') === 'suspended' && state('B') === 'suspended');
    await sleep(WATCHED_MS);
    const life = ['loading', 'running', 'suspended'];
    expect(states).toEqual({ A: [...life, ...life], B: [...life, ...life] });
    expect(kernel.debug.workers()).toEqual({ live: 0, pools: {} });
  });

  it('starts it once more when its handler throws on that record, and then lets it sleep', async () => {
    const { kernel, heard, spawn, onAsleep, starts, state } = setup();
    onAsleep('A', () => void kernel.publish(count, 1));
    spawn('A', { failOn: 1 });
    await until(() => heard.includes('A 1'));
    await until(() => state('A') === 'suspended');
    await sleep(WATCHED_MS);
    expect(state('A')).toBe('suspended');
    expect(starts('A')).toBe(2);
  });
});

describe('what an isolate leaves behind while it was awake', () => {
  it('starts it once more when its handler threw on a record, and then lets it sleep', async () => {
    const { kernel, heard, spawn, starts, state } = setup();
    spawn('A', { failOn: 1, awake: true });
    // Once it handles a record it has subscribed, so the next one isn't a replay.
    await kernel.publish(count, 0);
    await until(() => heard.includes('A 0'));
    await kernel.publish(count, 1);
    await until(() => heard.filter((h) => h === 'A 1').length === 2);
    await until(() => state('A') === 'suspended');
    await sleep(WATCHED_MS);
    expect(state('A')).toBe('suspended');
    expect(starts('A')).toBe(2);
  });

  it.each(['subscribe', 'watch'] as const)(
    "doesn't keep a pool awake with the state its members publish while they shut down (%s)",
    async (keep) => {
      const { states, spawn, starts, state } = setup();
      spawn('A', { keep, pool: 'p' });
      spawn('B', { keep, pool: 'p' });
      await until(() => ['A', 'B'].every((id) => states[id]?.includes('suspended')));
      await sleep(WATCHED_MS);
      expect([state('A'), state('B')]).toEqual(['suspended', 'suspended']);
      // Rarely, a member's record reaches the log after another member's
      // connection ended, and wakes the pool once, as any record does then.
      expect(starts('A')).toBeLessThanOrEqual(2);
      expect(starts('B')).toBeLessThanOrEqual(2);
    },
  );

  it.each(['subscribe', 'watch'] as const)(
    "doesn't wake it for the state it publishes while it shuts down (%s)",
    async (keep) => {
      const { states, spawn } = setup();
      spawn('A', { keep });
      await until(() => states['A']?.includes('suspended') ?? false);
      await sleep(WATCHED_MS);
      expect(states['A']).toEqual(['loading', 'running', 'suspended']);
    },
  );

  it("doesn't keep a pool awake with a member's record that lands after that member is gone", async () => {
    const { spawn, starts, states, state } = setup();
    spawn('A', { state: 'publish', pool: 'p' });
    spawn('B', { state: 'read', stopMs: 400, pool: 'p' });
    await until(() => ['A', 'B'].every((id) => states[id]?.includes('suspended')));
    await sleep(WATCHED_MS);
    expect([state('A'), state('B')]).toEqual(['suspended', 'suspended']);
    expect([starts('A'), starts('B')]).toEqual([1, 1]);
  });

  it("doesn't wake it for a watched value that it handled just before it closed", async () => {
    const { kernel, states, spawn, onAsleep } = setup();
    onAsleep('A', () => void kernel.publish(items, { n: 1 }, { key: 'k' }));
    spawn('A', { watch: true, stopMs: 60 });
    await until(() => states['A']?.includes('suspended') ?? false);
    await sleep(WATCHED_MS);
    expect(states['A']).toEqual(['loading', 'running', 'suspended']);
  });
});
