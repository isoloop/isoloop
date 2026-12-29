/*
 * The bus controller (design §1, ADR 0005, ADR 0007). Starts the bus worker
 * before any isolate, gives each isolate a MessageChannel end wired to the
 * bus (`attach`), carries `kernel.publish` / `kernel.subscribe` /
 * `kernel.watch`, and
 * supervises the bus with the same state machine as isolates: on a crash it
 * starts a new bus worker and asks the kernel to `reattach` every connected
 * isolate instead of restarting it.
 *
 * Contract errors (ADR 0003, decision 7) are fatal and never retried.
 */
import {
  createCommitter,
  deepFreeze,
  deliveryPoints,
  DEFAULT_COMMIT_INTERVAL_MS,
  topicConfigOf,
  type BusMetrics,
  type Committer,
  type BusRecord,
  type BusToHost,
  type BusToIsolate,
  type BusToTap,
  type CallResult,
  type ContractsList,
  type DurabilityDegraded,
  type ErrorCode,
  type Grants,
  type DeliveryConfig,
  type HostToBus,
  type OnView,
  type RequestVia,
  type SeedEvent,
  type StartPosition,
  type WatchOptions,
  isBusToHost,
  isBusToIsolate,
  isBusToTap,
  notEncodable,
} from '@isoloop/protocol';
import type { createWatchConnection, WatchConnection } from '@isoloop/protocol/watches';
import {
  initialSupervision,
  step,
  type CrashReason,
  type IsolateSupervision,
  type SupervisorConfig,
  type SupervisorEffect,
  type SupervisorInput,
} from '../supervisor/machine';
import { createRunning, type Running } from './respond';

export type BusFailure =
  /** The contracts module couldn't be used: the kernel can't start (ADR 0003). */
  | { code: ErrorCode; message: string }
  /** Crashed past the restart limit: isolates keep running, publishes reject (ADR 0007). */
  | { reason: CrashReason; message: string };

export type BusControllerEvents = {
  ready(first: boolean): void;
  /** Safe mode set these segments aside, as `<topic>/<file>` (ADR 0007, decision 5). */
  recovered(quarantined: string[]): void;
  /** Persistent topics run in memory on this bus (ADR 0007, decision 6). */
  degraded(reason: DurabilityDegraded): void;
  crash(reason: CrashReason, message: string): void;
  restart(restarts: number): void;
  failed(f: BusFailure): void;
  metrics(m: BusMetrics): void;
  /**
   * An isolate's bus port belongs to a bus worker that is gone. The kernel
   * answers with `connect(id, grants, { reattach: true })` and a `reattach`
   * message, or restarts the isolate.
   */
  reattach(isolateId: string): void;
  /** A record arrived for a suspended isolate's subscription (ADR 0001). */
  wake(isolateId: string, topic: string): void;
  /** Seeding news (ADR 0003, decision 18). */
  seed(e: SeedEvent): void;
  /** Persistent topics on disk the contracts no longer list (ADR 0003, decision 19). */
  orphaned(names: string[], bytes: number): void;
};

export type BusControllerOptions = {
  workerUrl: string;
  contracts: { url: string; list: ContractsList };
  heartbeatMs: number;
  supervisor: SupervisorConfig;
  /** The host's lateness so far, in ms, which the bus's kill and ready timers leave out. Default: none. */
  hostLagMs?: () => number;
  dev: boolean;
  events: BusControllerEvents;
  /** Every message from the bus worker, before it is handled (the kernel's I7 count). */
  onControlMessage?: (msg: unknown) => void;
  /** Host publishes and requests, together, buffered while no bus worker runs. Default 1,000. */
  inboxLimit?: number;
  /** `KernelConfig.bus.commitIntervalMs` for the host's own subscriptions (ADR 0016). Default 100. */
  commitIntervalMs?: number;
  /** `KernelConfig.bus.delivery`, passed to the bus at boot (ADR 0028, decision 5). */
  delivery?: DeliveryConfig;
  /** Loads the watch code (ADR 0023, point 47). Default: `import('@isoloop/protocol/watches')`; a test hook for a failing load. */
  importWatches?: () => Promise<{ createWatchConnection: typeof createWatchConnection }>;
};

export type HostSubscription = {
  topic: string;
  from: StartPosition;
  fn: (r: BusRecord) => void;
};

/** What a tap watches (ADR 0020, decision 3). */
export type TapSpec = { topics: string[]; maxPerSec?: number };

export interface BusController {
  /**
   * Wires a new bus connection for an isolate and returns the isolate's end.
   * A pool member names its `pool` and the `token` of this instance
   * (ADR 0023, point 36).
   */
  connect(
    isolateId: string,
    grants: Grants,
    o?: { reattach?: boolean; pool?: string; token?: string },
  ): MessagePort;
  /**
   * Wires a pool's hub (ADR 0023, point 35): one bus connection for the
   * pool's worker, which its members' watches share. `deliver` gets the
   * worker's end now, and a new one after each bus restart, with `reattach`.
   * @returns The function that detaches the hub, when the pool's worker ends.
   */
  connectHub(pool: string, deliver: (port: MessagePort, reattach: boolean) => void): () => void;
  /**
   * Ends an isolate's connection; its committed offsets stay (ADR 0005).
   * With `wake`, the bus watches its subscriptions for a suspended isolate.
   * With `suspended`, visual or headless, the topics it watched keep their
   * snapshot maps until it attaches again.
   */
  detach(isolateId: string, o?: { wake?: boolean; suspended?: boolean }): void;
  /** Forgets a suspended isolate the bus may still be watching for (stopped while asleep). */
  forget(isolateId: string): void;
  publish(topic: string, key: string | undefined, value: unknown): Promise<CallResult>;
  /**
   * `kernel.request` (ADR 0018, decision 4). `result` settles with the reply
   * or a failure; like a publish, it's sent again to the next bus if the bus
   * dies before answering. `cancel` stops waiting (a timeout or an abort):
   * the bus forgets the request after its own `timeoutMs`, and a late reply
   * is dropped.
   */
  request(
    topic: string,
    key: string | undefined,
    value: unknown,
    o: { timeoutMs: number; via?: RequestVia },
  ): { result: Promise<CallResult>; cancel(): void };
  /** Deletes an orphaned persistent topic (`kernel.dropTopic`). */
  drop(topic: string, force: boolean): Promise<CallResult>;
  subscribe(sub: HostSubscription): () => void;
  /**
   * `kernel.respond` (ADR 0030): answers the requests on `topic` on a bus
   * connection of its own, subscribed from `latest`. `handler` gets each
   * request record as it arrives, several at once, and what it returns or
   * resolves with goes back as the reply. The connection commits every
   * request before the oldest one still running. After a bus restart it is
   * bound first, and a reply to a request the old bus delivered is dropped.
   * `signal` aborts on `destroy()` and when the bus that delivered the
   * request dies.
   * @returns `off()`: unsubscribes at once; running handlers still reply,
   *   and the connection detaches, its offsets dropped, once the last one
   *   has settled and the bus has answered its reply.
   */
  respond(topic: string, handler: (r: BusRecord, signal: AbortSignal) => unknown): () => void;
  /**
   * `kernel.watch` (ADR 0023, points 30 to 34): every host watch shares one
   * host connection to the bus, and the watches on one topic share one bus
   * watch. After a bus restart the connection watches again with `have`.
   * @returns The function that ends this watch.
   */
  watch(topic: string, onView: OnView<unknown>, opts?: WatchOptions): () => void;
  /**
   * The inspection feed's tap (ADR 0020, decision 3): `fn` gets each
   * matching record as a preview, and the `skipped` counts. Not a consumer,
   * so it never shows in `bus:metrics`. It's opened again on each new bus
   * worker; records appended while none runs aren't seen. Returns the
   * function that ends it.
   */
  tap(spec: TapSpec, fn: (m: BusToTap) => void): () => void;
  /**
   * The last `last` retained records of `topic` (at most 100), oldest first,
   * as `RecordPreview`s in the result's `value` (ADR 0020, decision 3).
   */
  read(topic: string, last: number): Promise<CallResult>;
  /** How many times the bus worker was started again after a crash (ADR 0020, decision 2). */
  readonly restarts: number;
  /** Supervisor clock and page visibility, fed by the kernel. */
  feed(input: Extract<SupervisorInput, { k: 'tick' | 'hidden' | 'visible' }>): void;
  /** `failed` once the bus is down for good. */
  readonly state: IsolateSupervision['state'];
  /**
   * The page is freezing or going away: asks a running bus to write its
   * pending persistent records now. Nothing to do while no bus runs.
   */
  flush(): void;
  /** Test hook: kills the bus worker as a crash would. */
  crash(): void;
  /**
   * `kernel.destroy()` has begun: a delivery being handed out to a
   * `subscribe` callback or `respond` handler right now stops before its
   * next record. Deliveries that arrive later are handed out as before,
   * until `destroy()`.
   */
  interrupt(): void;
  destroy(): void;
}

/** Ids of the host's own bus connections; spawn rejects isolate ids with this prefix. */
export const HOST_CONNECTION_PREFIX = 'isoloop:';

/** A `kernel.watch` waiting for the watch code to load; `off` is set once it has started. */
type PendingWatch = {
  topic: string;
  onView: OnView<unknown>;
  opts: WatchOptions | undefined;
  off: (() => void) | undefined;
};

/** The one host connection every `kernel.watch` shares (ADR 0023, point 31). */
const WATCH_CONNECTION_ID = `${HOST_CONNECTION_PREFIX}host:watch`;

/** A pool hub's connection id; one per pool worker, so a pool started again gets a new one. */
const hubConnectionId = (pool: string, n: number): string =>
  `${HOST_CONNECTION_PREFIX}hub:${pool}:${n}`;

/** A hub's grants are ignored: each member's are checked at its `join` (ADR 0023, point 37). */
const NO_GRANTS: Grants = { publish: [], subscribe: [] };

const unavailable = (message: string): CallResult => ({
  ok: false,
  error: { code: 'bus_unavailable', message },
});

/**
 * A port nobody but the host listens to, answering everything with
 * `bus_unavailable`: what isolates get once the bus has failed for good.
 */
function deadPort(): MessagePort {
  const { port1, port2 } = new MessageChannel();
  port1.addEventListener('message', (e: MessageEvent<unknown>) => {
    const msg = e.data;
    if (typeof msg !== 'object' || msg === null || !('id' in msg)) return;
    const id: unknown = msg.id;
    if (typeof id !== 'string') return;
    const reply: BusToIsolate = { v: 1, t: 'result', re: id, p: unavailable('The bus is down') };
    port1.postMessage(reply);
  });
  port1.start();
  return port2;
}

type Conn = { grants: Grants; gen: number };

/** One handler run of a `kernel.respond` connection. */
type RespondRun = { ac: AbortController };

/** A `kernel.respond` connection (ADR 0030). */
type Responder = {
  id: string;
  topic: string;
  handler: (r: BusRecord, signal: AbortSignal) => unknown;
  port: MessagePort | null;
  committer: Committer | null;
  /** Requests delivered on `port` and not yet covered by a commit. */
  running: Running;
  /** The highest offset delivered on `port`, `-1` for none. */
  highest: number;
  /** Handlers running for requests the live bus delivered. */
  runs: Set<RespondRun>;
  /**
   * Ids of the replies sent on `port` that the bus hasn't answered yet. A
   * stopped responder waits for them, so its `detach`, sent on the control
   * port, can't reach the bus before a reply sent on this one.
   */
  replies: Set<string>;
  /** `off()` was called: it detaches once `runs` and `replies` are empty. */
  stopped: boolean;
  /** Generation of the bus it's bound to; `-1` before its first bind. */
  gen: number;
  /** The id of its `subscribe` while the bus hasn't confirmed it. */
  subscribing: string | undefined;
  /**
   * The host's requests on `topic` waiting while `subscribing`: sent once
   * the subscription is in place, since they'd otherwise reach the bus on
   * the control port before the subscribe on this one.
   */
  held: HostToBus[];
};

/** Refusals of a respond reply that aren't the handler's fault: another reply won, or the request is gone. */
const QUIET_REPLY_ERRORS: ReadonlySet<ErrorCode> = new Set(['already_replied', 'timeout']);

/** A crash this soon after `ready` still counts as one while loading (ADR 0007, decision 5). */
export const SAFE_MODE_WINDOW_MS = 2000;
/** Crashes while loading, in a row, before the next bus boots in safe mode. */
const SAFE_MODE_AFTER = 2;

type PendingPublish = {
  resolve: (r: CallResult) => void;
  sentTo: number | undefined;
  /** A `kernel.publish`, sent again if the bus dies before answering it (ADR 0007, step 6). */
  resend?: HostToBus;
};

/** A random epoch for the host's publish ids: one per page load (controller). */
const randomEpoch = (): number => crypto.getRandomValues(new Uint32Array(1))[0] ?? 0;

export function createBusController(o: BusControllerOptions): BusController {
  const limit = o.inboxLimit ?? 1000;
  const topics = o.contracts.list.topics.map(topicConfigOf);
  let sup = initialSupervision(performance.now());
  let worker: Worker | null = null;
  /** Generation of the live bus worker, or of the next one while none runs. */
  let gen = 0;
  let everReady = false;
  /** When the live bus worker sent `ready`; unset while it loads. */
  let readyAt: number | undefined;
  /** Crashes during or right after loading, in a row. */
  let loadCrashes = 0;
  let fatal = false;
  let destroyed = false;
  /** Counts `interrupt()` calls: a delivery stops when it changes under it. */
  let interrupts = 0;
  let spawnTimer: ReturnType<typeof setTimeout> | undefined;
  /** Control messages waiting for a worker. */
  const queue: { msg: HostToBus; transfer: Transferable[] }[] = [];
  const conns = new Map<string, Conn>();
  const results = new Map<string, PendingPublish>();
  let nextId = 0;
  /** The host's publish ids (ADR 0007, step 6): its instance, and a counter. */
  const epoch = randomEpoch();
  let seq = 0;
  /** Bus workers started after a crash, for the inspection feed. */
  let restarts = 0;
  /** Open taps, each on its own port to the bus worker of generation `gen`. */
  const taps = new Map<
    number,
    { spec: TapSpec; fn: (m: BusToTap) => void; port: MessagePort | null; gen: number }
  >();
  /** The host's own subscriptions, each on its own connection. */
  const hostSubs = new Map<
    string,
    {
      sub: HostSubscription;
      port: MessagePort | null;
      committer: Committer | null;
      /** Generation of the bus its `port` is attached to. */
      gen: number;
      /** Whether a bus took its subscribe: `false` when refused, unset until an answer is seen. */
      taken?: boolean;
    }
  >();

  /** `kernel.respond` connections by id, bound to a new bus before anything else. */
  const responders = new Map<string, Responder>();
  /** Ids for the respond connections' `subscribe` and `reply` messages. */
  let replyIds = 0;

  /** Pool hubs by connection id, each with where its worker's end goes. */
  const hubs = new Map<
    string,
    { pool: string; deliver: (port: MessagePort, reattach: boolean) => void }
  >();
  let hubSerial = 0;

  /** `kernel.watch`: one host connection, made at the first watch. */
  let watchConn: WatchConnection | undefined;
  /** The port the host's watch connection is on. */
  let watchPort: MessagePort | null = null;
  /** Watches made before the watch code arrived; each starts when it does. */
  const pendingWatches = new Set<PendingWatch>();
  /** The watch code's `import()` while it's in flight; cleared when it fails, so the next watch retries. */
  let watchLoad: Promise<void> | undefined;

  /**
   * Sends to the bus worker, or queues while none runs. A call whose value
   * can't be copied (a function, a getter that throws...) rejects here and is
   * forgotten, so that it stops neither the messages behind it nor a restart.
   */
  const send = (msg: HostToBus, transfer: Transferable[] = []): void => {
    if (!worker) {
      queue.push({ msg, transfer });
      return;
    }
    try {
      worker.postMessage(msg, transfer);
    } catch (err) {
      if (msg.id === undefined) throw err;
      // No entry: a getter ended the bus, which queued the call again after it rejected.
      const call = results.get(msg.id);
      results.delete(msg.id);
      call?.resolve(notEncodable(err));
    }
  };

  const down = (): boolean => fatal || sup.state === 'failed';

  /** No bus runs, and as many publishes and requests as may wait for one do. */
  const full = (): boolean =>
    !worker && queue.filter((q) => q.msg.t === 'publish' || q.msg.t === 'request').length >= limit;

  const kill = (): void => {
    if (!worker) return;
    worker.terminate();
    worker = null;
    gen++;
    // Respond handlers can no longer reply to the dead bus: abort and forget
    // them. A responder already stopped is done (ADR 0030, decisions 7 to 9).
    for (const [id, r] of responders) {
      for (const job of r.runs) job.ac.abort();
      r.runs.clear();
      // The dead bus answers no reply.
      r.replies.clear();
      // Held requests count as sent to the dead bus: the loop below queues them again.
      r.held.length = 0;
      r.subscribing = undefined;
      if (r.stopped) endResponder(id, false);
    }
    // Calls the dead worker never answered. Publishes go to the next bus, in
    // order: a persistent topic answers one it already wrote by its id, and a
    // memory topic's log is gone, so nothing duplicates (ADR 0007, step 6).
    // Anything else (a drop) may or may not have happened, so it rejects.
    for (const [id, p] of results) {
      if (p.sentTo === undefined) continue;
      if (p.resend) {
        p.sentTo = undefined;
        queue.push({ msg: p.resend, transfer: [] });
        continue;
      }
      results.delete(id);
      p.resolve(unavailable('The bus restarted before answering'));
    }
  };

  const failForGood = (f: BusFailure): void => {
    kill();
    clearTimeout(spawnTimer);
    queue.length = 0;
    for (const [id, p] of results) {
      results.delete(id);
      p.resolve(unavailable(f.message));
    }
    o.events.failed(f);
    if ('code' in f) return;
    // Crash loop: isolates keep running, each on a port that rejects everything.
    for (const id of conns.keys()) {
      if (!hostSubs.has(id) && !responders.has(id) && id !== WATCH_CONNECTION_ID && !hubs.has(id))
        o.events.reattach(id);
    }
    // A hub's worker gets a port that rejects everything too.
    for (const h of hubs.values()) h.deliver(deadPort(), true);
    if (watchConn) {
      watchPort?.close();
      watchPort = null;
      watchConn.failCalls(unavailable(f.message));
      watchConn.bind(null);
    }
  };

  const onMessage = (msg: BusToHost): void => {
    switch (msg.t) {
      case 'ready': {
        const first = !everReady;
        everReady = true;
        readyAt = performance.now();
        feed({ k: 'ready', at: readyAt });
        o.events.ready(first);
        if (msg.p.quarantined) o.events.recovered(msg.p.quarantined);
        if (msg.p.degraded) o.events.degraded(msg.p.degraded);
        if (msg.p.orphaned) o.events.orphaned(msg.p.orphaned.names, msg.p.orphaned.bytes);
        return;
      }
      case 'beat':
        feed({ k: 'beat', at: performance.now(), lagMs: msg.p.lagMs });
        return;
      case 'metrics':
        o.events.metrics(msg.p);
        return;
      case 'result': {
        const p = msg.re === undefined ? undefined : results.get(msg.re);
        if (!p || msg.re === undefined) return;
        results.delete(msg.re);
        p.resolve(msg.p);
        return;
      }
      case 'wake':
        o.events.wake(msg.p.isolateId, msg.p.topic);
        return;
      case 'seed':
        o.events.seed(msg.p);
        return;
      case 'error':
        if (msg.p.fatal && msg.p.code !== undefined) {
          // A contracts error: deterministic, so no restart (ADR 0003, decision 7).
          fatal = true;
          failForGood({ code: msg.p.code, message: msg.p.message });
          return;
        }
        if (msg.p.fatal) {
          feed({ k: 'error', at: performance.now(), fatal: true, message: msg.p.message });
          return;
        }
        console.error(`[isoloop] bus: ${msg.p.message}`);
        return;
      default: {
        const never: never = msg;
        return never;
      }
    }
  };

  const spawn = (): void => {
    if (destroyed || down()) return;
    let w: Worker;
    try {
      w = new Worker(o.workerUrl, { type: 'module', name: 'isoloop-bus' });
    } catch (err) {
      feed({
        k: 'spawnFailed',
        at: performance.now(),
        message: err instanceof Error ? err.message : String(err),
      });
      return;
    }
    worker = w;
    const mine = gen;
    w.addEventListener('message', (e: MessageEvent<unknown>) => {
      o.onControlMessage?.(e.data);
      if (worker === w && isBusToHost(e.data)) onMessage(e.data);
    });
    w.addEventListener('error', (e) => {
      e.preventDefault();
      if (worker === w)
        feed({ k: 'workerError', at: performance.now(), message: e.message || 'Unknown error' });
    });
    // A persisted record is the likely cause of crashing while loading, again.
    const safeMode = loadCrashes >= SAFE_MODE_AFTER;
    if (safeMode) loadCrashes = 0;
    readyAt = undefined;
    w.postMessage({
      v: 1,
      t: 'boot',
      p: {
        contractsUrl: o.contracts.url,
        topics,
        heartbeatMs: o.heartbeatMs,
        dev: o.dev,
        ...(safeMode ? { safeMode: true } : {}),
        ...(mine > 0 ? { restart: true } : {}),
        ...(o.delivery ? { delivery: o.delivery } : {}),
      },
    } satisfies HostToBus);
    // Respond connections first, so their subscribes are on the way before the
    // queue goes out and isolates reconnect (ADR 0030, decision 8).
    for (const [id, r] of responders) if (!r.stopped && r.gen < mine) bindRespond(id, r.gen >= 0);
    // A host request for one of them waits for its subscribe (decision 10).
    for (const q of queue.splice(0))
      if (!holdForResponder(q.msg, responders)) send(q.msg, q.transfer);
    for (const p of results.values()) p.sentTo ??= mine;
    feed({ k: 'spawned', at: performance.now() });
    if (mine > 0) {
      restarts++;
      o.events.restart(sup.restarts);
    }
    for (const [id, t] of taps) if (t.gen < mine) bindTap(id);
    // Connections made to an older bus move to this one. The bus buffers
    // their publishes while it loads its contracts (ADR 0003, decision 8).
    for (const [id, c] of conns) {
      if (c.gen >= mine || responders.has(id)) continue;
      const host = hostSubs.get(id);
      if (host) bindHost(id, host.sub, true);
      else if (id === WATCH_CONNECTION_ID) bindWatch(true);
      else if (hubs.has(id)) bindHub(id, true);
      else o.events.reattach(id);
    }
  };

  const run = (effects: SupervisorEffect[]): void => {
    for (const fx of effects) {
      switch (fx.k) {
        case 'terminate':
          kill();
          break;
        case 'spawn':
          clearTimeout(spawnTimer);
          spawnTimer = setTimeout(() => {
            spawnTimer = undefined;
            if (sup.state === 'restarting') spawn();
          }, fx.afterMs);
          break;
        case 'emit':
          if (fx.event === 'isolate:crash') {
            const loading =
              readyAt === undefined || performance.now() - readyAt < SAFE_MODE_WINDOW_MS;
            loadCrashes = loading ? loadCrashes + 1 : 0;
            o.events.crash(fx.data.reason, fx.data.message);
          } else if (fx.event === 'isolate:failed')
            failForGood({ reason: fx.data.reason, message: fx.data.message });
          break;
        case 'shutdown':
        case 'suspend':
        case 'wake':
        case 'showBusy':
        case 'hideBusy':
        case 'showFallback':
        case 'hideFallback':
          break;
      }
    }
  };

  function feed(input: SupervisorInput): void {
    const out = step(sup, input, o.supervisor, o.hostLagMs?.() ?? 0);
    sup = out.s;
    run(out.effects);
  }

  const connect: BusController['connect'] = (isolateId, grants, opts = {}) => {
    if (down()) {
      conns.delete(isolateId);
      return deadPort();
    }
    return attach(isolateId, grants, opts);
  };

  /** Sends `attach` for a connection and returns the isolate's (or the hub's) end. */
  const attach = (
    isolateId: string,
    grants: Grants,
    opts: { reattach?: boolean; pool?: string; token?: string; hub?: true },
  ): MessagePort => {
    const { port1, port2 } = new MessageChannel();
    conns.set(isolateId, { grants, gen });
    const msg: HostToBus = {
      v: 1,
      t: 'attach',
      p: {
        isolateId,
        grants,
        port: port2,
        ...(opts.reattach ? { reattach: true } : {}),
        ...(opts.pool === undefined ? {} : { pool: opts.pool }),
        ...(opts.token === undefined ? {} : { token: opts.token }),
        ...(opts.hub ? { hub: true as const } : {}),
      },
    };
    send(msg, [port2]);
    return port1;
  };

  /** (Re)connects one pool hub and hands its worker the new end. */
  const bindHub = (id: string, reattach: boolean): void => {
    const h = hubs.get(id);
    if (!h) return;
    const port = down() ? deadPort() : attach(id, NO_GRANTS, { reattach, pool: h.pool, hub: true });
    h.deliver(port, reattach);
  };

  /** (Re)opens one tap on the current (or next) bus worker. */
  const bindTap = (id: number): void => {
    const t = taps.get(id);
    if (!t) return;
    t.port?.close();
    const { port1, port2 } = new MessageChannel();
    t.port = port1;
    t.gen = gen;
    port1.addEventListener('message', (e: MessageEvent<unknown>) => {
      if (taps.get(id)?.port !== port1 || !isBusToTap(e.data)) return;
      try {
        t.fn(e.data);
      } catch (err) {
        console.error('[isoloop] tap handler threw', err);
      }
    });
    port1.start();
    const p = {
      topics: [...t.spec.topics],
      port: port2,
      ...(t.spec.maxPerSec === undefined ? {} : { maxPerSec: t.spec.maxPerSec }),
    };
    send({ v: 1, t: 'tap', p }, [port2]);
  };

  /** (Re)connects one host subscription and sends its subscribe. */
  const bindHost = (id: string, sub: HostSubscription, reattach: boolean): void => {
    const entry = hostSubs.get(id);
    if (!entry) return;
    entry.port?.close();
    entry.committer?.dispose();
    const port = connect(id, { publish: [], subscribe: ['*'] }, { reattach });
    // One `commits` per host port per commit interval, earlier at half the
    // credit (ADR 0016, decision 1, point 4).
    const committer = createCommitter({
      send: (offsets) => {
        port.postMessage({ v: 1, t: 'commits', p: { offsets } });
      },
      ...(o.commitIntervalMs === undefined ? {} : { intervalMs: o.commitIntervalMs }),
    });
    // Offsets settled on the old port go first on the new one (decision 1, point 2).
    const carried = entry.committer?.pending();
    // Their delivery seq belonged to the old connection, which numbered its
    // own; 0 claims no delivery on this one (ADR 0016, point 13).
    if (carried)
      for (const [topic, { offset }] of carried) committer.settle(topic, { offset, seq: 0 }, 0);
    committer.flush();
    entry.port = port;
    entry.committer = committer;
    entry.gen = gen;
    port.addEventListener('message', (e: MessageEvent<unknown>) => {
      const msg = e.data;
      if (!isBusToIsolate(msg)) return;
      if (msg.t === 'result') entry.taken ||= msg.p.ok;
      if (msg.t !== 'deliver') return;
      const at = interrupts;
      /**
       * This delivery still hands out records: the subscription not ended,
       * rebound or destroyed, its bus not dead (`kill` bumps `gen`), and the
       * kernel's destroy not begun since the delivery started.
       */
      const open = (): boolean =>
        hostSubs.get(id) === entry && entry.port === port && entry.gen === gen && interrupts === at;
      for (const r of msg.p.records) {
        // Checked before each record: a callback may unsubscribe, destroy the
        // controller or the kernel, or crash the bus (which bumps `gen`), and
        // then none of the records after it in this delivery reach `fn`.
        if (!open()) return;
        try {
          sub.fn(r);
        } catch (err) {
          console.error('[isoloop] kernel.subscribe handler threw', err);
        }
      }
      // Every record reached `fn`: the whole delivery is settled at once, its
      // last offset and its seq, unless the last callback ended the
      // connection as above (its committer is then disposed or its bus gone).
      const last = msg.p.records.at(-1);
      if (last && open())
        committer.settle(sub.topic, { offset: last.offset, seq: msg.p.seq }, msg.p.records.length);
    });
    port.start();
    // Sent to an earlier bus and no answer seen: it may have been taken, so it
    // gets the choice that never starts later (ADR 0007, step 3).
    const resent = entry.taken ?? (reattach && sub.from !== 'earliest');
    const p = { topic: sub.topic, from: sub.from, resent };
    port.postMessage({ v: 1, t: 'subscribe', id: 'subscribe', p });
  };

  /**
   * (Re)connects one respond connection and subscribes it from `latest`
   * (ADR 0030, decisions 3, 6 and 8). Offsets settled on the old port and
   * not yet sent are dropped: those requests may be delivered again, and
   * their handlers run again.
   */
  const bindRespond = (id: string, reattach: boolean): void => {
    const r = responders.get(id);
    if (!r) return;
    r.port?.close();
    r.committer?.dispose();
    const port = connect(id, { publish: [], subscribe: [r.topic] }, { reattach });
    const committer = createCommitter({
      send: (offsets) => {
        port.postMessage({ v: 1, t: 'commits', p: { offsets } });
      },
      ...(o.commitIntervalMs === undefined ? {} : { intervalMs: o.commitIntervalMs }),
    });
    r.port = port;
    r.committer = committer;
    r.gen = gen;
    r.running = createRunning();
    r.highest = -1;
    r.replies.clear();
    port.addEventListener('message', (e: MessageEvent<unknown>) => {
      const msg = e.data;
      if (r.port !== port || !isBusToIsolate(msg)) return;
      if (msg.t === 'result' && msg.re !== undefined && msg.re === r.subscribing) {
        r.subscribing = undefined;
        if (!msg.p.ok)
          console.error(
            `[isoloop] kernel.respond could not subscribe to ${r.topic}: ${msg.p.error.message}`,
          );
        for (const held of r.held.splice(0)) send(held);
        return;
      }
      if (msg.t === 'result') {
        if (!msg.p.ok && !QUIET_REPLY_ERRORS.has(msg.p.error.code))
          console.error(
            `[isoloop] kernel.respond: the bus refused a reply on ${r.topic}: ${msg.p.error.message}`,
          );
        if (msg.re !== undefined && r.replies.delete(msg.re)) endIfDone(r);
        return;
      }
      if (msg.t !== 'deliver') return;
      const points = deliveryPoints(
        msg.p.seq,
        msg.p.records.map((rec) => rec.offset),
        r.highest,
      );
      const at = interrupts;
      for (const [i, rec] of msg.p.records.entries()) {
        // Checked before each record, since a handler may call off(), destroy
        // the kernel or crash the bus: after off() nothing new starts
        // (decision 7), and a record from a dead bus is never answered.
        if (
          r.stopped ||
          r.port !== port ||
          r.gen !== gen ||
          responders.get(r.id) !== r ||
          interrupts !== at
        )
          return;
        r.highest = Math.max(r.highest, rec.offset);
        const point = points[i];
        if (point) runRespond(r, port, rec, r.running.add(point));
      }
    });
    port.start();
    r.subscribing = `subscribe${++replyIds}`;
    port.postMessage({
      v: 1,
      t: 'subscribe',
      id: r.subscribing,
      p: { topic: r.topic, from: 'latest' },
    });
  };

  /**
   * Runs the handler for one delivered record at once (decision 6). Its
   * reply goes out on `port` only while the bus that delivered the record
   * runs (decision 8). A record without `req` isn't a request: it settles
   * at once.
   */
  const runRespond = (r: Responder, port: MessagePort, rec: BusRecord, token: number): void => {
    const job: RespondRun = { ac: new AbortController() };
    const settled = (): void => {
      // Forgotten when its bus died: nothing to commit on the new one.
      if (!r.runs.delete(job)) return;
      if (r.stopped) {
        endIfDone(r);
        return;
      }
      const moved = r.running.settle(token);
      if (moved) r.committer?.settle(r.topic, moved.point, moved.records);
    };
    if (!rec.req) {
      const moved = r.running.settle(token);
      if (moved) r.committer?.settle(r.topic, moved.point, moved.records);
      return;
    }
    r.runs.add(job);
    const reply = (value: unknown): void => {
      if (r.runs.has(job)) {
        const id = `respond${++replyIds}`;
        try {
          port.postMessage({
            v: 1,
            t: 'reply',
            id,
            p: { topic: r.topic, offset: rec.offset, value },
          });
          r.replies.add(id);
        } catch (err) {
          // A value structured clone can't copy (a function, a Symbol...):
          // nothing is sent, as for a handler that throws (decision 4).
          console.error(`[isoloop] kernel.respond could not send the reply on ${r.topic}`, err);
        }
      }
      settled();
    };
    const failed = (err: unknown): void => {
      // Once aborted, a failure is dropped as a reply would be (ADR 0030, amended).
      if (!job.ac.signal.aborted)
        console.error(`[isoloop] kernel.respond handler threw on ${r.topic}`, err);
      settled();
    };
    let out: unknown;
    try {
      out = r.handler(rec, job.ac.signal);
    } catch (err) {
      failed(err);
      return;
    }
    Promise.resolve(out).then(reply, failed);
  };

  /**
   * Ends a stopped responder once no handler runs and the bus has answered
   * every reply it sent (decision 7). The wait for those answers ends when
   * they come, or when the bus dies (`kill`) or the kernel is destroyed.
   */
  const endIfDone = (r: Responder): void => {
    if (r.stopped && r.runs.size === 0 && r.replies.size === 0) endResponder(r.id, true);
  };

  /** Ends a stopped responder's connection, detaching it with its offsets dropped when a bus runs. */
  const endResponder = (id: string, detach: boolean): void => {
    const r = responders.get(id);
    if (!r) return;
    responders.delete(id);
    r.committer?.dispose();
    r.port?.close();
    for (const held of r.held.splice(0)) send(held);
    if (conns.delete(id) && detach && worker)
      send({ v: 1, t: 'detach', p: { isolateId: id, keepOffsets: false } });
  };

  /** (Re)connects the watch connection; on a new bus, every topic is watched again with `have`. */
  const bindWatch = (reattach: boolean): void => {
    if (!watchConn) return;
    const c = watchConn;
    watchPort?.close();
    const port = connect(WATCH_CONNECTION_ID, { publish: [], subscribe: ['*'] }, { reattach });
    watchPort = port;
    c.bind(port);
    port.addEventListener('message', (e: MessageEvent<unknown>) => {
      const msg = e.data;
      if (watchPort !== port || !isBusToIsolate(msg)) return;
      c.receive(msg);
    });
    port.start();
    if (reattach) c.watches.reattach();
  };

  const intervalMs = o.commitIntervalMs ?? DEFAULT_COMMIT_INTERVAL_MS;

  /**
   * Loads the watch code (ADR 0023, point 47), then starts every watch that
   * waited for it. A failed import is reported and forgotten, and the watches
   * stay queued for the next `kernel.watch`, which loads again.
   */
  const loadWatchCode = (): void => {
    if (watchConn || watchLoad) return;
    const load = (o.importWatches ?? (() => import('@isoloop/protocol/watches')))().then(
      (m) => {
        if (destroyed) return;
        const c = watchConn ?? makeWatchConnection(m.createWatchConnection);
        for (const w of pendingWatches) {
          pendingWatches.delete(w);
          w.off = c.watches.watch(w.topic, w.onView, w.opts);
        }
      },
      (err: unknown) => {
        console.error('[isoloop] kernel.watch could not load its code', err);
      },
    );
    watchLoad = load;
    void load.then(() => {
      if (watchLoad === load) watchLoad = undefined;
    });
  };

  /** Makes the host's watch connection, once the watch code is here. */
  const makeWatchConnection = (create: typeof createWatchConnection): WatchConnection => {
    // The burst rule (ADR 0023, point 22) on the host connection: it has no
    // subscriptions, so its `commits` carry only `seen`.
    const c = create({
      intervalMs,
      isDown: down,
      now: () => performance.now(),
      onError: (err) => {
        console.error('[isoloop] kernel.watch', err);
      },
      delivered: () => {},
      ...(o.dev ? { freeze: deepFreeze } : {}),
    });
    watchConn = c;
    if (!down()) bindWatch(false);
    return c;
  };

  /** Ends a connection; `detach` on the controller, and a hub's end. */
  const detachConn: BusController['detach'] = (isolateId, opts = {}) => {
    if (!conns.delete(isolateId)) return;
    const i = queue.findIndex((q) => q.msg.t === 'attach' && q.msg.p.isolateId === isolateId);
    const p = {
      isolateId,
      keepOffsets: true,
      ...(opts.wake ? { wake: true } : {}),
      ...(opts.suspended ? { suspended: true } : {}),
    };
    if (i >= 0) {
      queue.splice(i, 1);
      if (opts.wake) send({ v: 1, t: 'detach', p });
    } else if (worker) send({ v: 1, t: 'detach', p });
  };

  spawn();

  return {
    connect,

    connectHub(pool, deliver) {
      const id = hubConnectionId(pool, ++hubSerial);
      hubs.set(id, { pool, deliver });
      bindHub(id, false);
      return () => {
        // A hub's detach is plain: its members' detaches carry their sleep (point 42).
        if (hubs.delete(id)) detachConn(id);
      };
    },

    detach(isolateId, opts = {}) {
      detachConn(isolateId, opts);
    },

    forget(isolateId) {
      if (worker && !conns.has(isolateId))
        send({ v: 1, t: 'detach', p: { isolateId, keepOffsets: true } });
    },

    publish(topic, key, value) {
      if (down()) return Promise.resolve(unavailable('The bus is down'));
      if (full()) return Promise.resolve(unavailable(tooManyCalls(limit)));
      const id = `h${++nextId}`;
      return new Promise((resolve) => {
        const p = key === undefined ? { topic, value } : { topic, key, value };
        const msg: HostToBus = { v: 1, t: 'publish', id, p: { ...p, epoch, seq: ++seq } };
        results.set(id, { resolve, sentTo: worker ? gen : undefined, resend: msg });
        send(msg);
      });
    },

    request(topic, key, value, { timeoutMs, via }) {
      if (down()) return { result: Promise.resolve(unavailable('The bus is down')), cancel() {} };
      if (full())
        return {
          result: Promise.resolve(unavailable(tooManyCalls(limit))),
          cancel() {},
        };
      const id = `h${++nextId}`;
      const p = {
        topic,
        value,
        timeoutMs,
        ...(key === undefined ? {} : { key }),
        ...(via === undefined ? {} : { via }),
      };
      const msg: HostToBus = { v: 1, t: 'request', id, p: { ...p, epoch, seq: ++seq } };
      const result = new Promise<CallResult>((resolve) => {
        results.set(id, { resolve, sentTo: worker ? gen : undefined, resend: msg });
        if (!holdForResponder(msg, responders)) send(msg);
      });
      return {
        result,
        cancel() {
          results.delete(id);
          const i = queue.findIndex((q) => q.msg === msg);
          if (i >= 0) queue.splice(i, 1);
          // Queued or re-sent, it may be held by a responder it met on a later bus.
          for (const r of responders.values()) {
            const h = r.held.indexOf(msg);
            if (h >= 0) r.held.splice(h, 1);
          }
        },
      };
    },

    drop(topic, force) {
      if (down()) return Promise.resolve(unavailable('The bus is down'));
      const id = `h${++nextId}`;
      return new Promise((resolve) => {
        results.set(id, { resolve, sentTo: worker ? gen : undefined });
        send({ v: 1, t: 'drop', id, p: { topic, force } });
      });
    },

    tap(spec, fn) {
      const id = ++nextId;
      taps.set(id, { spec, fn, port: null, gen });
      if (!down()) bindTap(id);
      return () => {
        const t = taps.get(id);
        if (!t) return;
        taps.delete(id);
        t.port?.postMessage({ v: 1, t: 'close', p: {} });
        t.port?.close();
      };
    },

    read(topic, last) {
      if (down()) return Promise.resolve(unavailable('The bus is down'));
      const id = `h${++nextId}`;
      return new Promise((resolve) => {
        results.set(id, { resolve, sentTo: worker ? gen : undefined });
        send({ v: 1, t: 'read', id, p: { topic, last } });
      });
    },

    get restarts() {
      return restarts;
    },

    subscribe(sub) {
      const id = `${HOST_CONNECTION_PREFIX}host:${++nextId}`;
      hostSubs.set(id, { sub, port: null, committer: null, gen });
      if (!down()) bindHost(id, sub, false);
      return () => {
        const entry = hostSubs.get(id);
        hostSubs.delete(id);
        entry?.committer?.flush();
        entry?.committer?.dispose();
        entry?.port?.close();
        if (conns.delete(id) && worker)
          send({ v: 1, t: 'detach', p: { isolateId: id, keepOffsets: false } });
      };
    },

    respond(topic, handler) {
      const id = `${HOST_CONNECTION_PREFIX}host:${++nextId}`;
      responders.set(id, {
        id,
        topic,
        handler,
        port: null,
        committer: null,
        running: createRunning(),
        highest: -1,
        runs: new Set(),
        replies: new Set(),
        stopped: false,
        gen: -1,
        subscribing: undefined,
        held: [],
      });
      // With no bus running, the next one binds it first.
      if (worker && !down()) bindRespond(id, false);
      return () => {
        const r = responders.get(id);
        if (!r || r.stopped) return;
        r.stopped = true;
        // No commits after off(): the broker would refuse them (decision 7).
        r.committer?.dispose();
        if (r.port && r.gen === gen && worker)
          r.port.postMessage({ v: 1, t: 'unsubscribe', p: { topic } });
        endIfDone(r);
      };
    },

    watch(topic, onView, opts) {
      if (watchConn) return watchConn.watches.watch(topic, onView, opts);
      // The watch code loads on the first call; this watch waits for it.
      const w: PendingWatch = { topic, onView, opts, off: undefined };
      pendingWatches.add(w);
      loadWatchCode();
      return () => {
        pendingWatches.delete(w);
        w.off?.();
        w.off = undefined;
      };
    },

    feed,

    get state() {
      return fatal ? 'failed' : sup.state;
    },

    flush() {
      if (worker && !down()) worker.postMessage({ v: 1, t: 'flush', p: {} } satisfies HostToBus);
    },

    crash() {
      if (worker)
        feed({
          k: 'workerError',
          at: performance.now(),
          message: 'Crashed on purpose (test hook)',
        });
    },

    interrupt() {
      interrupts++;
    },

    destroy() {
      interrupts++;
      destroyed = true;
      pendingWatches.clear();
      clearTimeout(spawnTimer);
      for (const h of hostSubs.values()) {
        h.committer?.dispose();
        h.port?.close();
      }
      hostSubs.clear();
      for (const r of responders.values()) {
        for (const job of r.runs) job.ac.abort();
        r.runs.clear();
        r.replies.clear();
        r.committer?.dispose();
        r.port?.close();
      }
      responders.clear();
      if (watchConn) {
        watchPort?.close();
        watchPort = null;
        watchConn.dispose();
      }
      for (const t of taps.values()) t.port?.close();
      taps.clear();
      worker?.terminate();
      worker = null;
    },
  };
}

/**
 * Holds a host request for the respond connection on its topic whose
 * subscribe the bus hasn't answered yet (ADR 0030, decision 10). Returns
 * `false` when there's none, or for any other message: send it now.
 */
function holdForResponder(msg: HostToBus, responders: ReadonlyMap<string, Responder>): boolean {
  if (msg.t !== 'request') return false;
  for (const r of responders.values()) {
    // `subscribing` is set only while the bus it's bound to runs.
    if (r.topic !== msg.p.topic || r.subscribing === undefined) continue;
    r.held.push(msg);
    return true;
  }
  return false;
}

// Below the controller so the line numbers the diagrams cite stay put.
const tooManyCalls = (limit: number): string =>
  `Too many bus calls waiting for an answer (limit ${limit.toLocaleString('en-US')}): await publishes or keep fewer in flight`;
