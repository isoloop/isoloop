// Stand-in workers and a clock the test moves by hand, for tests of what the
// kernel decides in one call or one supervision check. With them a page that
// stalls is one jump of the clock, and nothing depends on how fast a real
// worker starts.
import { vi } from 'vitest';

/** What `postMessage` was given, as far as these tests read it. */
type Sent = { t: string; p: Record<string, unknown> };
const isSent = (m: unknown): m is Sent => typeof m === 'object' && m !== null && 't' in m;

/**
 * A worker that runs in the page and says nothing by itself, except `bye`
 * when it's asked to shut down.
 */
export class StandInWorker extends EventTarget {
  readonly name: string;
  readonly got: Sent[] = [];
  ended = false;

  constructor(name: string) {
    super();
    this.name = name;
  }

  postMessage(msg: unknown): void {
    if (!isSent(msg)) return;
    this.got.push(msg);
    if (msg.t === 'shutdown') queueMicrotask(() => this.say('bye'));
  }

  terminate(): void {
    this.ended = true;
  }

  /** Sends the kernel a message, handled before this returns. */
  say(t: string, p: Record<string, unknown> = {}): void {
    if (!this.ended) this.dispatchEvent(new MessageEvent('message', { data: { v: 1, t, p } }));
  }

  /** `ready`, in the render format `init` asked for. */
  ready(): void {
    const init = this.got.find((m) => m.t === 'init');
    this.say('ready', {
      runtime: 'test',
      adapter: 'test',
      ...(init ? { renderFmt: init.p['renderFmt'] } : {}),
    });
  }

  /** A heartbeat of an isolate that got its last record `sinceDeliveryMs` ago. */
  beat(sinceDeliveryMs = 0): void {
    this.say('beat', { lagMs: 0, idle: { sinceDeliveryMs, inFlight: 0, holds: [] } });
  }
}

export type StandIns = {
  /** Every worker started so far, in order. */
  made: StandInWorker[];
  /** The newest worker called `name`. */
  last: (name: string) => StandInWorker;
  /** Names whose `new Worker` throws. */
  refused: Set<string>;
};

/** Replaces `Worker` until `vi.unstubAllGlobals()`. */
export function standInWorkers(): StandIns {
  const made: StandInWorker[] = [];
  const newest = new Map<string, StandInWorker>();
  const refused = new Set<string>();
  vi.stubGlobal(
    'Worker',
    class extends StandInWorker {
      constructor(_url: string | URL, o: WorkerOptions) {
        const name = o.name ?? '';
        super(name);
        // The kernel's feature check reads `type` this way, and gives no name.
        if (o.type !== 'module' || name === '' || refused.has(name)) throw new Error('no worker');
        made.push(this);
        newest.set(name, this);
      }
    },
  );
  return {
    made,
    refused,
    last(name) {
      const w = newest.get(name);
      if (!w) throw new Error(`no worker "${name}"`);
      return w;
    },
  };
}

export type HeldClock = {
  /** Moves `performance.now()` on; nothing runs meanwhile. */
  forward: (ms: number) => void;
  /** Runs the kernel's supervision check, due every 50 ms, once. */
  check: () => void;
};

/**
 * Stops `performance.now()` and holds back every 50 ms interval, until
 * `vi.restoreAllMocks()` and `vi.unstubAllGlobals()`. Call it before `createKernel`.
 */
export function holdClock(): HeldClock {
  let now = performance.now();
  const checks: (() => void)[] = [];
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  vi.stubGlobal(
    'setInterval',
    new Proxy(globalThis.setInterval, {
      apply(real, self, args: [() => void, number?]) {
        if (args[1] !== 50) return Reflect.apply(real, self, args);
        checks.push(args[0]);
        return 0;
      },
    }),
  );
  return {
    forward: (ms) => {
      now += ms;
    },
    check: () => {
      if (checks.length !== 1) throw new Error(`${checks.length} checks, expected the kernel's`);
      for (const fn of checks) fn();
    },
  };
}

/**
 * Replaces `IntersectionObserver` until `vi.unstubAllGlobals()`, so that the
 * test says which surfaces are in view. Call it before `createKernel`.
 */
export function holdView(): { show: (id: string, inView: boolean) => void } {
  const seen: { el: Element; tell: (inView: boolean) => void }[] = [];
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      readonly #tell: (entries: { target: Element; isIntersecting: boolean }[]) => void;
      constructor(tell: (entries: { target: Element; isIntersecting: boolean }[]) => void) {
        this.#tell = tell;
      }
      observe(el: Element): void {
        seen.push({
          el,
          tell: (isIntersecting) => this.#tell([{ target: el, isIntersecting }]),
        });
      }
      unobserve(): void {}
      disconnect(): void {}
    },
  );
  return {
    show(id, inView) {
      const s = seen.find(({ el }) => el instanceof HTMLElement && el.dataset['isolateId'] === id);
      if (!s) throw new Error(`the surface of "${id}" isn't observed`);
      s.tell(inView);
    },
  };
}
