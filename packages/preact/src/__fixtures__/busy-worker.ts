// Starts the real bootstrap with visual members and sums each member's
// `busyMs` from the beats (ADR 0017), for the adapters' busy-time tests.
//
// The window is counted in renders, not in milliseconds: a member whose config
// has `tick` posts `{ t: 'tick', name }` from each render, and the window ends
// once a member has rendered a given number of times. A loaded machine
// stretches the intervals, so a fixed duration holds fewer renders; a count of
// renders bills the same work however long it takes.
import type { HostToIsolate } from '@isoloop/protocol';

const live: Worker[] = [];

type Member = { name: string; config: unknown };

const field = (d: unknown, key: string): unknown =>
  typeof d === 'object' && d !== null ? Reflect.get(d, key) : undefined;

const membersOf = (d: unknown): Record<string, unknown> | undefined => {
  if (field(d, 't') !== 'beat') return undefined;
  const m = field(field(d, 'p'), 'members');
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the beat's shape (protocol)
  return typeof m === 'object' && m !== null ? (m as Record<string, unknown>) : undefined;
};

/** `worker` runs the bootstrap; made by the test, so Vite sees `new Worker(new URL(…))`. */
export type BusyWorker = {
  /**
   * Waits until a beat has reported every member and each member with a
   * `tick` has rendered, then starts the window at the next beat: what was
   * billed before it (start-up) is dropped.
   */
  settle(): Promise<void>;
  /**
   * Waits until `name` has rendered `renders` times in the window, then for
   * the beat after that render, which bills it. Returns what each member was
   * billed in the window.
   */
  sumOver(name: string, renders: number): Promise<Map<string, number>>;
};

export function busyWorker(worker: Worker, src: string, members: Member[]): BusyWorker {
  live.push(worker);
  const sums = new Map<string, number>();
  const ticks = new Map<string, number>();
  /** Members a beat has reported: they run. */
  const running = new Set<string>();
  /** Runs after each message, until it returns true. */
  const waiters = new Set<(beat: boolean) => boolean>();
  const until = (done: (beat: boolean) => boolean): Promise<void> =>
    new Promise((resolve) => {
      waiters.add((beat) => {
        if (!done(beat)) return false;
        resolve();
        return true;
      });
    });

  worker.addEventListener('message', (e: MessageEvent<unknown>) => {
    const by = membersOf(e.data);
    if (by) {
      for (const [name, r] of Object.entries(by)) {
        running.add(name);
        const ms = field(r, 'busyMs');
        if (typeof ms === 'number') sums.set(name, (sums.get(name) ?? 0) + ms);
      }
    } else if (field(e.data, 't') === 'tick') {
      const name = String(field(e.data, 'name'));
      ticks.set(name, (ticks.get(name) ?? 0) + 1);
    }
    for (const w of waiters) if (w(by !== undefined)) waiters.delete(w);
  });
  for (const { name, config } of members) {
    const { port2 } = new MessageChannel();
    const init: HostToIsolate = {
      v: 1,
      t: 'init',
      isolate: name,
      p: {
        isolateId: name,
        protocol: { min: 1, max: 1 },
        renderFmt: 'isoloop-dom@1',
        config,
        grants: { publish: [], subscribe: [] },
        busPort: port2,
        heartbeatMs: 100,
        src,
      },
    };
    worker.postMessage(init, [port2]);
  }
  const ticking = members
    .map(({ config }) => field(config, 'tick'))
    .filter((t): t is string => typeof t === 'string');
  return {
    async settle(): Promise<void> {
      await until(
        () =>
          members.every((m) => running.has(m.name)) &&
          ticking.every((t) => (ticks.get(t) ?? 0) > 0),
      );
      // A beat bills the work done before it, so from the next beat on, the
      // sums hold only work whose renders are counted from here.
      await until((beat) => {
        if (!beat) return false;
        sums.clear();
        ticks.clear();
        return true;
      });
    },
    async sumOver(name: string, renders: number): Promise<Map<string, number>> {
      await until(() => (ticks.get(name) ?? 0) >= renders);
      await until((beat) => beat);
      return new Map(sums);
    },
  };
}

/** Terminates every worker `busyWorker` was given. */
export function stopBusyWorkers(): void {
  for (const w of live.splice(0)) w.terminate();
}
