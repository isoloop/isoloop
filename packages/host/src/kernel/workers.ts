/*
 * An isolate's worker, from its start to its end: it starts once the last one
 * with its id is gone, as `lifecycle.ts` decides, gets its bus port and its
 * place in a pool, and is given a while to shut down. Only this module writes
 * a slot's `loaded`, `graceTimer`, `closed`, `onClosed`, `waiting`,
 * `inspectEnd` and `token`. Nothing here is made per isolate but its
 * worker's listeners: a pool's messages go past every member.
 */
import type { Grants, HostToIsolate } from '@isoloop/protocol';
import type { BusController } from '../bus/controller-types';
import { serveInspectPort, type InspectFeed } from '../inspect/inspect';
import type { HostRenderBridge } from '../render/bridge';
import type { Compositor } from '../render/compositor';
import { ISOLOOP_DOM_FMT } from '../render/isoloop-dom';
import type { SupervisorInput } from '../supervisor/machine';
import { DEFAULT_GRANTS } from './config-rules';
import type { CallSlot, HostCalls } from './host-calls';
import type { IsolateManifest, KernelConfig, KernelEvent, KernelEvents } from './kernel-types';
import { afterClosed, keptByBus, startFate } from './lifecycle';
import { createLoader, type LoadedWorker, type Loader, type LoadOptions } from './loader';
import type { MessageSlot, Messages } from './messages';
import { membership } from './pool-rules';
import type { Sleep, SleepSlot } from './sleep';

/** An isolate as this module sees it. The kernel owns it. */
export type WorkerSlot = {
  readonly manifest: IsolateManifest;
  loaded: LoadedWorker | null;
  /** Terminates a worker that outlives its shutdown grace. */
  graceTimer: ReturnType<typeof setTimeout> | undefined;
  /** Settled once the worker is gone. */
  closed: Promise<void>;
  onClosed: () => void;
  /** Starts once the last worker with its id is gone (`mayStart`). */
  waiting: boolean;
  /** Ends the `inspect` port of this worker (ADR 0020, decision 6), for an isolate holding `inspect`. */
  inspectEnd: (() => void) | undefined;
  /**
   * A pool member's instance token (ADR 0023, point 36): new at each start,
   * kept across a bus restart's reattach, since that's the same instance.
   */
  token: string | undefined;
};

export type Workers<S> = {
  loader: Loader;
  /** Isolates whose worker is still shutting down, by id: stopped ones, and suspended ones. */
  closing: ReadonlyMap<string, S>;
  /** Messages the main thread received, by type: the I7 test hook (`kernel.debug`). */
  received: Readonly<Record<string, number>>;
  count: (msg: unknown) => void;
  /** Starts a worker for the isolate, at once or when its last one is gone. */
  start: (slot: S, o?: { wake?: boolean }) => void;
  /** Asks the worker to shut down, and ends it when `graceMs` have passed. */
  shutdown: (slot: S, graceMs: number, reason?: 'stop' | 'suspend') => void;
  /** Ends the worker now. */
  terminate: (slot: S) => void;
};

export function createWorkers<S extends WorkerSlot & CallSlot & MessageSlot & SleepSlot>(o: {
  config: Pick<KernelConfig, 'dev' | 'workers'>;
  slots: ReadonlyMap<string, S>;
  compositor: Pick<Compositor, 'reset'>;
  calls: Pick<HostCalls, 'ended'>;
  /** How often it beats and sends its commits. */
  intervals: Required<Pick<LoadOptions, 'heartbeatMs' | 'commitIntervalMs'>>;
  /** Workers at once before the page is warned. */
  budget: number;
  sourceFor: (src: string) => Pick<LoadOptions, 'source'>;
  bridgeFor: (id: string) => HostRenderBridge;
  controller: () => BusController | undefined;
  messages: () => Messages<S>;
  sleep: () => Pick<Sleep<S>, 'idle' | 'started'>;
  /** An inspector for an isolate that holds `inspect`. */
  inspect: () => ReturnType<InspectFeed['open']>;
  feed: (slot: S, input: SupervisorInput) => void;
  emit: <E extends KernelEvent>(event: E, data: KernelEvents[E]) => void;
}): Workers<S> {
  const {
    config,
    slots,
    compositor,
    calls,
    intervals,
    budget,
    controller,
    messages,
    sleep,
    inspect,
    feed,
  } = o;
  /**
   * Isolates whose worker is still shutting down, by id: stopped ones, and
   * suspended ones. The next worker for the id starts once this one is gone:
   * the bus connection, the pool member and the surface all go by the id.
   */
  const closing = new Map<string, S>();
  /** Messages the main thread received, by type: the I7 test hook (`kernel.debug`). */
  const received: Record<string, number> = {};
  /** Pool members share a worker, so each of its messages reaches several listeners: count it once. */
  const counted = new WeakSet<Event>();
  const count = (msg: unknown): void => {
    const t: unknown = typeof msg === 'object' && msg !== null ? Reflect.get(msg, 't') : undefined;
    const k = typeof t === 'string' ? t : '?';
    received[k] = (received[k] ?? 0) + 1;
  };
  let warnedBudget = false;

  const terminate = (slot: S): void => {
    clearTimeout(slot.graceTimer);
    slot.graceTimer = undefined;
    calls.ended(slot);
    slot.inspectEnd?.();
    slot.inspectEnd = undefined;
    if (!slot.loaded) return;
    // First, since the last member's end also ends its pool's hub (ADR 0023, point 42).
    controller()?.detach(slot.manifest.id, keptByBus(slot));
    slot.loaded.terminate();
    slot.loaded = null;
    if (closing.get(slot.manifest.id) === slot) closing.delete(slot.manifest.id);
    slot.onClosed();
  };

  /** Reading an isolate's manifest can run a getter of the page, which can end the worker. */
  const post = (slot: S, msg: HostToIsolate): void => {
    slot.loaded?.post(msg);
  };

  const shutdown = (slot: S, graceMs: number, reason: 'stop' | 'suspend' = 'stop'): void => {
    if (!slot.loaded) return;
    closing.set(slot.manifest.id, slot);
    post(slot, { v: 1, t: 'shutdown', p: { reason, graceMs } });
    slot.graceTimer = setTimeout(() => {
      terminate(slot);
    }, graceMs);
  };

  // A pool's hub (ADR 0023, point 35): one bus connection per pool worker,
  // detached plainly when the worker ends.
  const loader = createLoader({
    hub: (pool, worker) =>
      controller()?.connectHub(pool, (port, reattach) => {
        const msg: HostToIsolate = {
          v: 1,
          t: 'hub',
          p: { pool, port, ...(reattach ? { reattach: true as const } : {}) },
        };
        worker.postMessage(msg, [port]);
      }) ?? (() => {}),
  });
  /** Pool members' instance tokens: unique on this page, which is all the bus needs. */
  let tokens = 0;

  /**
   * Whether it may start now. When the last worker with its id, stopped or
   * suspended, hasn't said `bye`, it starts after that one, so that its end
   * can't be this one's, nor end this one's bus connection or pool member. It
   * waits at most the stop grace (`stopGraceMs`).
   */
  const mayStart = (slot: S): boolean => {
    const prev = closing.get(slot.manifest.id);
    const fate = startFate(prev !== undefined, slot.waiting);
    if (fate !== 'wait') return fate === 'start';
    slot.waiting = true;
    void prev?.closed.then(() => {
      const next = afterClosed(
        slot.waiting,
        () => slots.get(slot.manifest.id) === slot,
        () => slot.sup.state,
      );
      if (!next) return;
      slot.waiting = false;
      if (next === 'start') start(slot);
      else feed(slot, { k: 'wake' });
    });
    return false;
  };

  const start = (slot: S, { wake }: { wake?: boolean } = {}): void => {
    const { manifest } = slot;
    // However it starts, it no longer waits to wake: a restart takes it out of the queue.
    sleep().started(slot);
    if (!mayStart(slot)) return;
    slot.waiting = false;
    messages().started(slot);
    if (manifest.surface) {
      compositor.reset(manifest.id, o.bridgeFor(manifest.id));
    }
    const bus = controller();
    let grants: Grants;
    let loaded: LoadedWorker;
    try {
      grants = manifest.grants ?? DEFAULT_GRANTS;
      // Each start of a pool member is a new instance, with a token of its own.
      slot.token = manifest.pool === undefined ? undefined : `t${++tokens}`;
      const member = membership(slot);
      const busPort = bus ? bus.connect(manifest.id, grants, member) : new MessageChannel().port2; // no bus worker: an unconnected port
      loaded = loader.load({
        bootstrapUrl: config.workers.isolateBootstrap,
        id: manifest.id,
        src: manifest.src,
        config: manifest.config ?? null,
        grants,
        renderFmt: manifest.surface ? ISOLOOP_DOM_FMT : 'none',
        // By name: spreading `intervals` here made a spawn 8% slower in V8.
        heartbeatMs: intervals.heartbeatMs,
        commitIntervalMs: intervals.commitIntervalMs,
        busPort,
        ...(wake ? { wake: true } : {}),
        ...(manifest.pool === undefined ? {} : { pool: manifest.pool }),
        ...(config.dev ? { dev: true } : {}),
        ...o.sourceFor(manifest.src),
        ...(slot.token === undefined ? {} : { token: slot.token }),
      });
    } catch (err) {
      bus?.detach(manifest.id);
      // Free memory before the retry: suspend every idle suspendable isolate (ADR 0001).
      const at = performance.now();
      for (const other of slots.values())
        if (other !== slot && sleep().idle(other, at)) feed(other, { k: 'suspend' });
      const message = err instanceof Error ? err.message : String(err);
      feed(slot, { k: 'spawnFailed', at: performance.now(), message });
      return;
    }
    loaded.worker.addEventListener('message', (e: MessageEvent<unknown>) => {
      if (!counted.has(e)) {
        counted.add(e);
        count(e.data);
      }
      if (slot.loaded === loaded && loaded.mine(e.data)) messages().take(slot, e.data);
    });
    loaded.worker.addEventListener('error', (e) => {
      e.preventDefault();
      if (slot.loaded === loaded)
        feed(slot, {
          k: 'workerError',
          at: performance.now(),
          pool: loaded.pool,
          message: e.message || 'Unknown error',
        });
    });
    loaded.worker.addEventListener('messageerror', () => {
      if (slot.loaded === loaded)
        feed(slot, {
          k: 'workerError',
          at: performance.now(),
          pool: loaded.pool,
          message: 'A message from the isolate could not be deserialised',
        });
    });
    slot.loaded = loaded;
    if (grants.inspect === true) {
      // Its own port to the host, never through the bus (ADR 0020, decision 6).
      const { port1, port2 } = new MessageChannel();
      slot.inspectEnd = serveInspectPort(port1, inspect());
      loaded.post({ v: 1, t: 'inspect', p: { port: port2 } }, [port2]);
    }
    slot.closed = new Promise((resolve) => {
      slot.onClosed = resolve;
    });
    feed(slot, { k: 'spawned', at: performance.now() });
    const n = loader.workers();
    if (n > budget && !warnedBudget) {
      warnedBudget = true;
      console.warn(
        `Isoloop: ${n} isolate workers are running, more than the budget of ${budget}. Each worker has its own heap; see ADR 0001.`,
      );
      o.emit('workers:budget', { live: n, budget });
    }
  };

  return { loader, closing, received, count, start, shutdown, terminate };
}
