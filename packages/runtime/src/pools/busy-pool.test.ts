/*
 * Busy time through the bootstrap (ADR 0017): in a pool, each member's
 * `busyMs` in the beat is its own work, whether it runs from a timer chain,
 * an interval, animation frames or a port it made; an own worker reports it
 * in `idle`.
 */
import type { HostToIsolate, IdleReport } from '@isoloop/protocol';
import { afterEach, describe, expect, it } from 'vitest';

const workers: Worker[] = [];
afterEach(() => {
  for (const w of workers.splice(0)) w.terminate();
});

const src = new URL('../__fixtures__/busy-member.ts', import.meta.url).href;

type Beat = { t: 'beat'; p: { idle?: IdleReport; members?: Record<string, IdleReport> } };
const isBeat = (d: unknown): d is Beat =>
  typeof d === 'object' && d !== null && Reflect.get(d, 't') === 'beat';
type Tick = { t: 'tick'; name: string };
const isTick = (d: unknown): d is Tick =>
  typeof d === 'object' &&
  d !== null &&
  Reflect.get(d, 't') === 'tick' &&
  typeof Reflect.get(d, 'name') === 'string';

/** Runs after each message from a worker, until it returns true (`beat`: the message was a beat). */
type Waiter = (beat: boolean) => boolean;

/** Resolves once `done` returns true, checked after each message. */
function until(waiters: Set<Waiter>, done: Waiter): Promise<void> {
  return new Promise((resolve) => {
    waiters.add((beat) => {
      if (!done(beat)) return false;
      resolve();
      return true;
    });
  });
}

/**
 * Starts a worker with `members` (by name; `undefined`: an own worker) and sums
 * their busy time. Windows are counted in runs, not milliseconds (#623): a
 * member whose config has `tick` posts `{ t: 'tick', name }` from each run, and
 * a loaded machine stretches the timers, so a fixed duration held fewer runs.
 */
function start(members: { name: string | undefined; config: unknown }[]) {
  const worker = new Worker(new URL('../bootstrap.ts', import.meta.url), { type: 'module' });
  workers.push(worker);
  const sums = new Map<string, number>();
  const ticks = new Map<string, number>();
  /** Members a beat has reported: they run. */
  const running = new Set<string>();
  const waiters = new Set<Waiter>();
  worker.addEventListener('message', (e: MessageEvent<unknown>) => {
    const d = e.data;
    if (isBeat(d)) {
      const { idle, members: by } = d.p;
      for (const name of Object.keys(by ?? {})) running.add(name);
      if (idle?.busyMs !== undefined) sums.set('(own)', (sums.get('(own)') ?? 0) + idle.busyMs);
      for (const [name, r] of Object.entries(by ?? {}))
        if (r.busyMs !== undefined) sums.set(name, (sums.get(name) ?? 0) + r.busyMs);
    } else if (isTick(d)) ticks.set(d.name, (ticks.get(d.name) ?? 0) + 1);
    for (const w of waiters) if (w(isBeat(d))) waiters.delete(w);
  });
  for (const { name, config } of members) {
    const { port2 } = new MessageChannel();
    const init: HostToIsolate = {
      v: 1,
      t: 'init',
      ...(name === undefined ? {} : { isolate: name }),
      p: {
        isolateId: name ?? 'own',
        protocol: { min: 1, max: 1 },
        renderFmt: 'none',
        config,
        grants: { publish: [], subscribe: [] },
        busPort: port2,
        heartbeatMs: 100,
        src,
      },
    };
    worker.postMessage(init, [port2]);
  }
  return {
    /**
     * Waits until `name` has run and a beat has reported every pool member,
     * then starts the window at the next beat: a beat bills the work done
     * before it, so from there the sums hold only work whose runs are counted.
     */
    async settle(name: string): Promise<void> {
      await until(
        waiters,
        () =>
          (ticks.get(name) ?? 0) > 0 &&
          members.every((m) => m.name === undefined || running.has(m.name)),
      );
      await until(waiters, (beat) => {
        if (!beat) return false;
        sums.clear();
        ticks.clear();
        return true;
      });
    },
    /** Waits until `name` has run `runs` times in the window, then for the beat that bills the last run; returns the window's sums. */
    async sumOver(name: string, runs: number): Promise<Map<string, number>> {
      await until(waiters, () => (ticks.get(name) ?? 0) >= runs);
      await until(waiters, (beat) => beat);
      return new Map(sums);
    },
  };
}

/** Each wait is for a count of runs or beats; the limit only bounds a hang. */
const limit = { timeout: 30_000 };

describe('busy time in the beat', () => {
  for (const via of ['timeout', 'interval', 'raf', 'port'] as const) {
    it(`bills a pool member's work from ${via} to it, not its neighbour`, limit, async () => {
      const w = start([
        { name: 'heavy', config: { via, burnMs: 3, tick: 'heavy' } },
        // No tick: posting one costs time too, which would be billed to it.
        { name: 'light', config: { via, burnMs: 0 } },
      ]);
      await w.settle('heavy');
      const sums = await w.sumOver('heavy', 120);
      const heavy = sums.get('heavy') ?? 0;
      const light = sums.get('light') ?? 0;
      // 120 runs of at least 3 ms each, the spin's own clock: 360 ms or more,
      // whatever the load.
      expect(heavy).toBeGreaterThan(100);
      expect(light).toBeLessThan(heavy / 10);
    });
  }

  it("reports an own worker's busy time in idle", limit, async () => {
    const w = start([{ name: undefined, config: { via: 'interval', burnMs: 3, tick: 'own' } }]);
    await w.settle('own');
    // 40 runs of at least 3 ms each: 120 ms or more.
    expect((await w.sumOver('own', 40)).get('(own)') ?? 0).toBeGreaterThan(80);
  });
});

/** A pool the test drives member by member: ticks, busy time, stops and inits. */
function pool() {
  const worker = new Worker(new URL('../bootstrap.ts', import.meta.url), { type: 'module' });
  workers.push(worker);
  const ticks = new Map<string, number>();
  const sums = new Map<string, number>();
  /** The members the last beat reported, since the last `bye`. */
  let reported = new Set<string>();
  const byes = new Map<string, () => void>();
  const waiters = new Set<Waiter>();
  worker.addEventListener('message', (e: MessageEvent<unknown>) => {
    const d = e.data;
    if (typeof d !== 'object' || d === null) return;
    if (isTick(d)) ticks.set(d.name, (ticks.get(d.name) ?? 0) + 1);
    else if (isBeat(d)) {
      reported = new Set(Object.keys(d.p.members ?? {}));
      for (const [name, r] of Object.entries(d.p.members ?? {}))
        if (r.busyMs !== undefined) sums.set(name, (sums.get(name) ?? 0) + r.busyMs);
    } else if (Reflect.get(d, 't') === 'bye') {
      // A beat before the `bye` may still have reported the member that left.
      reported = new Set();
      byes.get(String(Reflect.get(d, 'isolate')))?.();
    }
    for (const w of waiters) if (w(isBeat(d))) waiters.delete(w);
  });
  return {
    init(name: string, config: unknown): void {
      const { port2 } = new MessageChannel();
      const init: HostToIsolate = {
        v: 1,
        t: 'init',
        isolate: name,
        p: {
          isolateId: name,
          protocol: { min: 1, max: 1 },
          renderFmt: 'none',
          config,
          grants: { publish: [], subscribe: [] },
          busPort: port2,
          heartbeatMs: 100,
          src,
        },
      };
      worker.postMessage(init, [port2]);
    },
    /** Stops `name` and resolves on its `bye`. */
    stop(name: string): Promise<void> {
      const bye = new Promise<void>((r) => byes.set(name, r));
      const msg: HostToIsolate = {
        v: 1,
        t: 'shutdown',
        isolate: name,
        p: { reason: 'stop', graceMs: 200 },
      };
      worker.postMessage(msg);
      return bye;
    },
    ticks: (name: string): number => ticks.get(name) ?? 0,
    /** Whether a beat since the last `bye` reported `name`: it runs. */
    reported: (name: string): boolean => reported.has(name),
    /** Waits until `ok` holds, checked after each message from the worker. */
    until: (ok: () => boolean): Promise<void> => until(waiters, ok),
    /** Waits for the next beat, then clears the busy time: from there the sums hold only later work. */
    reset: (): Promise<void> =>
      until(waiters, (beat) => {
        if (!beat) return false;
        sums.clear();
        return true;
      }),
    /** Waits for the next beat, which bills the work done before it; returns the busy time since `reset`. */
    async take(): Promise<Map<string, number>> {
      await until(waiters, (beat) => beat);
      return new Map(sums);
    },
  };
}

describe('a stopped pool member (ADR 0015, decision 9)', () => {
  for (const via of ['timeout', 'interval', 'raf', 'port'] as const) {
    // The neighbour's runs are the clock (#623): a loaded machine stretches
    // timers, so a fixed wait held fewer runs of either.
    it(
      `never runs its ${via} callbacks again, while a neighbour keeps running`,
      limit,
      async () => {
        const p = pool();
        p.init('gone', { via, burnMs: 1, tick: 'gone' });
        p.init('stays', { via: 'interval', burnMs: 0, tick: 'stays' });
        await p.until(() => p.ticks('gone') > 5);
        await p.stop('gone');
        const gone = p.ticks('gone');
        const stays = p.ticks('stays');
        // 50 more runs of the neighbour, on the same worker: 500 ms or more of
        // its 10 ms timers, many times the gap between the stopped member's runs.
        await p.until(() => p.ticks('stays') >= stays + 50);
        expect(p.ticks('gone')).toBe(gone);
      },
    );
  }

  it('bills nothing of its old copy to a member restarted under the same name', limit, async () => {
    const p = pool();
    // A neighbour, as a pool's worker usually has one; its runs are the clock.
    p.init('other', { via: 'interval', burnMs: 0, tick: 'other' });
    p.init('task', { via: 'interval', burnMs: 3, tick: 'old' });
    await p.until(() => p.ticks('old') > 5);
    await p.stop('task');
    // The same name again, with no work: only its own (near-zero) time counts.
    // No tick: posting one costs time too, which would be billed to it.
    p.init('task', { via: 'interval', burnMs: 0 });
    // `reported` was cleared at the old copy's `bye`, which the worker posts
    // after taking it out of the beat: a beat that reports `task` now
    // reports the new copy.
    await p.until(() => p.reported('task'));
    await p.reset();
    // 100 runs of the neighbour, on the same 10 ms interval as the old copy:
    // were the old copy still running, about as many runs of 3 ms, 300 ms.
    const from = p.ticks('other');
    await p.until(() => p.ticks('other') >= from + 100);
    const got = await p.take();
    // The beat reports it again: it did restart.
    expect(got.has('task')).toBe(true);
    expect(got.get('task') ?? 0).toBeLessThan(30);
  });
});
