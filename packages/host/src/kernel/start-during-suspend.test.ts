// An isolate started again while its old worker still shuts down for
// suspension (#813): it starts once that worker is gone, and keeps its own.
import { afterEach, describe, expect, it, vi } from 'vitest';
import list, { count, notes } from '../__fixtures__/contracts';
import { createKernel, type Kernel, type KernelConfig, type KernelEvents } from '../index';

const url = (path: string): string => new URL(path, import.meta.url).href;
const worker = (path: string): string => `${url(path)}?worker_file&type=module`;

const kernels: Kernel[] = [];
afterEach(async () => {
  vi.unstubAllGlobals();
  await Promise.all(kernels.splice(0).map((k) => k.destroy()));
  document.body.replaceChildren();
});

const until = (fn: () => boolean) => vi.waitUntil(fn, { timeout: 8000, interval: 10 });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The kernel ends a worker that hasn't shut down after this long. */
const GRACE_MS = 1000;

/** Sent to isolates that stay awake until they get it, so that only the test decides when they sleep. */
const SLEEP = -1;
const held = { awakeUntil: SLEEP };

type Opts = { stopMs: number; awakeUntil?: number; pool?: string; surface?: Element };
type Event = { id: string; what: string; at: number };

function setup(config: Partial<KernelConfig> = {}) {
  const kernel = createKernel({
    contracts: { url: url('../__fixtures__/contracts.ts'), list },
    workers: {
      isolateBootstrap: worker('../../../runtime/src/bootstrap.ts'),
      bus: worker('../../../bus/src/worker.ts'),
    },
    supervisor: { backoff: { initialMs: 50 } },
    ...config,
  });
  kernels.push(kernel);
  const events: Event[] = [];
  kernel.on('isolate:state', (e: KernelEvents['isolate:state']) =>
    events.push({ id: e.id, what: e.state, at: performance.now() }),
  );
  kernel.on('isolate:crash', (e) =>
    events.push({ id: e.id, what: `crash: ${e.reason}`, at: performance.now() }),
  );
  const heard = new Set<string>();
  kernel.subscribe(notes, (r) => void heard.add(r.value), { from: 'earliest' });

  const state = (id: string) => kernel.isolates().find((s) => s.id === id)?.state;
  const reach = (want: string, ...ids: string[]) =>
    until(() => ids.every((i) => state(i) === want));
  const spawn = (id: string, { stopMs, awakeUntil, ...rest }: Opts) =>
    kernel.spawn({
      id,
      src: url('../__fixtures__/slow-to-stop.ts'),
      grants: { publish: ['*'], subscribe: ['*'] },
      suspend: { whenIdle: { afterMs: 300 } },
      config: awakeUntil === undefined ? { stopMs } : { stopMs, awakeUntil },
      ...rest,
    });
  /** Spawns isolates, sends each to sleep, and waits until it is. */
  const asleep = async (isolates: Record<string, Opts>) => {
    for (const [id, o] of Object.entries(isolates)) spawn(id, o);
    const ids = Object.keys(isolates);
    if (Object.values(isolates).some((o) => o.awakeUntil === SLEEP)) {
      await kernel.publish(count, SLEEP);
    }
    await until(() => ids.every((id) => events.some((e) => e.id === id && e.what === 'suspended')));
    events.length = 0;
  };
  /** What has happened to one isolate since it fell asleep. */
  const of = (id: string) => events.filter((e) => e.id === id).map((e) => e.what);
  let n = 0;
  /**
   * Keeps isolates busy with records until well after the grace of the old
   * worker, then checks that each still answers.
   */
  const outlive = async (...ids: string[]) => {
    const busy = setInterval(() => void kernel.publish(count, ++n), 50);
    await sleep(GRACE_MS + 500);
    clearInterval(busy);
    const last = ++n;
    await kernel.publish(count, last);
    await until(() => ids.every((id) => heard.has(`${id} ${last}`)));
  };
  return { kernel, events, heard, state, reach, spawn, asleep, of, outlive };
}

const hide = (el: HTMLElement, hidden: boolean): void => {
  el.style.display = hidden ? 'none' : '';
};

/** Makes every worker called `name` fail for 100 ms from the first try: returns when each was tried. */
const failWorkers = (name: string): number[] => {
  const tries: number[] = [];
  vi.stubGlobal(
    'Worker',
    class extends Worker {
      constructor(src: string | URL, o?: WorkerOptions) {
        if (o?.name === name) {
          const at = performance.now();
          tries.push(at);
          if (at - (tries[0] ?? at) < 100) throw new Error('no worker');
        }
        super(src, o);
      }
    },
  );
  return tries;
};
const resume = (k: Kernel): void => void k.resume('A');
const restart = (k: Kernel): void => void k.restart('A');
const respawn = (k: Kernel): void => {
  void k.stop('A');
};

describe('started again while its old worker shuts down for suspension', () => {
  it.each([
    ['kernel.resume()', (k: Kernel): void => void k.resume('A'), []],
    ['kernel.restart()', (k: Kernel): void => void k.restart('A'), ['restarting']],
    ['a bus restart', (k: Kernel): void => k.debug.crashBus(), []],
  ] as const)('by %s: it starts once, and keeps its worker', async (_name, act, before) => {
    const { kernel, reach, asleep, of, outlive } = setup();
    await asleep({ A: { stopMs: 800, ...held } });
    await sleep(50);
    act(kernel);
    await reach('running', 'A');
    await outlive('A');
    expect(of('A')).toEqual([...before, 'loading', 'running']);
    expect(kernel.debug.workers().live).toBe(1);
  });

  it('by its surface coming back into view: it starts once, and keeps its worker', async () => {
    const { kernel, state, reach, spawn, of, events, outlive } = setup();
    const surface = document.createElement('div');
    surface.style.height = '20px';
    document.body.append(surface);
    spawn('A', { stopMs: 800, surface });
    await reach('running', 'A');
    hide(surface, true);
    await until(() => state('A') === 'suspended');
    events.length = 0;
    await sleep(50);
    hide(surface, false);
    await reach('running', 'A');
    await outlive('A');
    expect(of('A')).toEqual(['loading', 'running']);
    expect(kernel.debug.workers().live).toBe(1);
  });

  it('by a record for another member of its pool: both keep their instances', async () => {
    const { kernel, reach, asleep, of, outlive } = setup();
    await asleep({
      A: { stopMs: 0, pool: 'p', ...held },
      B: { stopMs: 800, pool: 'p', ...held },
    });
    await sleep(100); // `A` is gone, so a record wakes it
    await kernel.publish(count, 0);
    await reach('running', 'A');
    await outlive('A', 'B');
    expect(of('A')).toEqual(['loading', 'running']);
    expect(of('B')).toEqual(['loading', 'running']);
    expect(kernel.debug.workers().live).toBe(1);
    expect(kernel.debug.workers().pools['p']).toHaveLength(2);
  });

  it('with an onShutdown handler that never returns: it starts after the grace', async () => {
    const { kernel, events, reach, asleep, of, outlive } = setup();
    await asleep({ A: { stopMs: -1, ...held } });
    const from = performance.now();
    void kernel.resume('A');
    await reach('running', 'A');
    const loading = events.find((e) => e.what === 'loading');
    expect((loading?.at ?? 0) - from).toBeGreaterThan(GRACE_MS - 200);
    await outlive('A');
    expect(of('A')).toEqual(['loading', 'running']);
  });

  it('when idle for less time than the shutdown takes: it wakes, sleeps and wakes again', async () => {
    const { kernel, heard, reach, asleep, of } = setup();
    await asleep({ A: { stopMs: 900 } });
    await sleep(100);
    void kernel.resume('A');
    await sleep(1500 + GRACE_MS); // no records: it sleeps again
    await reach('suspended', 'A');
    await sleep(GRACE_MS); // its worker is gone, so the bus may wake it
    await kernel.publish(count, 1);
    await until(() => heard.has('A 1'));
    expect(of('A').filter((what) => what.startsWith('crash'))).toEqual([]);
  });

  it.each([
    [
      'two wakes',
      (k: Kernel): void => {
        void k.resume('A');
        void k.resume('A');
      },
      [],
    ],
    [
      'a wake and a restart',
      (k: Kernel): void => {
        void k.resume('A');
        void k.restart('A');
      },
      ['restarting'],
    ],
  ] as const)('%s during the wait: one worker', async (_name, act, before) => {
    const { kernel, reach, asleep, of, outlive } = setup();
    await asleep({ A: { stopMs: 600, ...held } });
    act(kernel);
    await reach('running', 'A');
    await outlive('A');
    expect(of('A')).toEqual([...before, 'loading', 'running']);
    expect(kernel.debug.workers().live).toBe(1);
  });

  describe('when the browser fails to create the worker for a moment after the wait', () => {
    it.each([
      ['two wakes', [resume, resume]],
      ['four wakes', [resume, resume, resume, resume]],
      ['wakes and restarts', [resume, restart, resume, restart]],
      ['four restarts after a stop and a spawn', [respawn, restart, restart, restart, restart]],
    ] as const)('%s: each try waits for the backoff, and the isolate runs', async (_name, acts) => {
      const { kernel, state, reach, spawn, asleep } = setup();
      await asleep({ A: { stopMs: 500, ...held } });
      const tries = failWorkers('A');
      for (const act of acts) {
        act(kernel);
        if (act === respawn) spawn('A', { stopMs: 0, awakeUntil: -2 });
        // Apart, so that a restart's own timer has asked for its start too.
        // oxlint-disable-next-line no-await-in-loop -- one after the other
        await sleep(20);
      }
      expect(tries).toEqual([]);
      await until(() => state('A') === 'running' || state('A') === 'failed');
      expect(state('A')).toBe('running');
      for (const [i, at] of tries.entries()) {
        if (i > 0) expect(at - (tries[i - 1] ?? 0)).toBeGreaterThan(40); // 50 ms, then longer
      }
      await reach('running', 'A');
      expect(kernel.debug.workers().live).toBe(1);
    });

    it("four restarts of a pool's last member: each try waits for the backoff, and it runs", async () => {
      const { kernel, events, state, asleep } = setup();
      await asleep({
        A: { stopMs: 0, pool: 'p', ...held },
        B: { stopMs: 500, pool: 'p', ...held },
      });
      await sleep(60); // `A` is gone, so the pool's worker ends with `B`
      const tries = failWorkers('pool:p');
      for (let i = 0; i < 4; i++) {
        void kernel.restart('B');
        // oxlint-disable-next-line no-await-in-loop -- one after the other, as above
        await sleep(20);
      }
      expect(tries).toEqual([]);
      await until(() => state('B') === 'running' || state('B') === 'failed');
      expect(state('B')).toBe('running');
      expect(tries.length).toBeGreaterThan(1);
      for (const [i, at] of tries.entries()) {
        if (i > 0) expect(at - (tries[i - 1] ?? 0)).toBeGreaterThan(40);
      }
      expect(events.filter((e) => e.id === 'A')).toEqual([]);
      expect(kernel.debug.workers().live).toBe(1);
    });
  });

  it('stopped during the wait, then spawned again: only the new isolate starts', async () => {
    const { kernel, reach, spawn, asleep, of, outlive } = setup();
    await asleep({ A: { stopMs: 600, ...held } });
    void kernel.resume('A');
    await sleep(50);
    void kernel.stop('A');
    spawn('A', { stopMs: 0, awakeUntil: -2 });
    await reach('running', 'A');
    await outlive('A');
    expect(of('A')).toEqual(['stopped', 'loading', 'running']);
    expect(kernel.debug.workers().live).toBe(1);
  });

  it('kernel.destroy() during the wait: nothing starts', async () => {
    const { kernel, asleep, of } = setup();
    await asleep({ A: { stopMs: 600 }, B: { stopMs: 600 } });
    void kernel.resume('A');
    void kernel.restart('B');
    await sleep(50);
    await kernel.destroy();
    expect(kernel.debug.workers().live).toBe(0);
    await sleep(200);
    expect(kernel.debug.workers().live).toBe(0);
    expect(of('A')).toEqual(['stopped']);
    expect(of('B')).toEqual(['restarting', 'stopped']);
  });

  it('maxConcurrentWakes holds once the old workers are gone, and nobody waits behind one', async () => {
    const { kernel, events, reach, asleep } = setup({ suspend: { maxConcurrentWakes: 1 } });
    const slow = { stopMs: 800 };
    await asleep({ A: slow, B: slow, C: slow, D: { stopMs: 0 } });
    for (const id of ['A', 'B', 'C', 'D']) void kernel.resume(id);
    await until(() =>
      ['A', 'B', 'C', 'D'].every((id) => events.some((e) => e.id === id && e.what === 'running')),
    );
    const loading = new Set<string>();
    let most = 0;
    for (const e of events) {
      if (e.what === 'loading') loading.add(e.id);
      else loading.delete(e.id);
      most = Math.max(most, loading.size);
    }
    expect(most).toBe(1);
    expect(events.find((e) => e.what === 'loading')?.id).toBe('D');
    await reach('suspended', 'A', 'B', 'C', 'D');
  });

  it('a pool that falls asleep again meanwhile wakes and sleeps as a whole', async () => {
    const { kernel, heard, reach, asleep, of } = setup();
    await asleep({ A: { stopMs: 0, pool: 'p' }, B: { stopMs: -1, pool: 'p' } });
    void kernel.resume('A'); // `B` waits for the whole grace, longer than `A` stays awake
    await until(() => of('A').includes('suspended'));
    expect(of('B')).toEqual([]);
    await until(() => of('B').includes('running'));
    expect(of('A').filter((what) => what === 'loading')).toHaveLength(2);
    await reach('suspended', 'A', 'B');
    await sleep(GRACE_MS + 200);
    expect(kernel.debug.workers()).toEqual({ live: 0, pools: {} });
    await kernel.publish(count, 1);
    await until(() => heard.has('A 1') && heard.has('B 1'));
    expect([...of('A'), ...of('B')].filter((what) => what.startsWith('crash'))).toEqual([]);
  });

  it("the pool's worker fails meanwhile: the member that waits starts in the new one", async () => {
    const workers: Worker[] = [];
    vi.stubGlobal(
      'Worker',
      class extends Worker {
        constructor(src: string | URL, o?: WorkerOptions) {
          super(src, o);
          if (o?.name === 'pool:p') workers.push(this);
        }
      },
    );
    const { kernel, reach, asleep, of, outlive } = setup();
    await asleep({
      A: { stopMs: 0, pool: 'p', ...held },
      B: { stopMs: -1, pool: 'p', ...held },
    });
    void kernel.resume('B');
    await reach('running', 'A');
    expect(of('B')).toEqual([]);
    workers[0]?.dispatchEvent(new ErrorEvent('error', { message: 'broken' }));
    // Gone with its last member, not kept until `B` runs out of grace.
    expect(kernel.debug.workers()).toEqual({ live: 0, pools: {} });
    await reach('running', 'A', 'B');
    await outlive('A', 'B');
    expect(of('B')).toEqual(['loading', 'running']);
    expect(workers).toHaveLength(2);
  });
});
