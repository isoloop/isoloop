/* The bus controller's types, and the values its parts share. */
import type {
  BusMetrics,
  BusRecord,
  BusToIsolate,
  BusToTap,
  CallResult,
  ContractsList,
  DeliveryConfig,
  DurabilityDegraded,
  ErrorCode,
  Grants,
  HostToBus,
  OnView,
  RequestVia,
  SeedEvent,
  StartPosition,
  WatchOptions,
} from '@isoloop/protocol';
import type { createWatchConnection } from '@isoloop/protocol/watches';
import type {
  CrashReason,
  IsolateSupervision,
  SupervisorConfig,
  SupervisorInput,
} from '../supervisor/machine';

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

export const unavailable = (message: string): CallResult => ({
  ok: false,
  error: { code: 'bus_unavailable', message },
});

/**
 * A port nobody but the host listens to, answering everything with
 * `bus_unavailable`: what isolates get once the bus has failed for good.
 */
export function deadPort(): MessagePort {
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

/** What the controller's parts use of it. Each part owns its own state; none writes another's. */
export interface BusLink {
  /** Sends to the running bus worker, or queues for the next one. */
  send: (msg: HostToBus, transfer?: Transferable[]) => void;
  /** Generation of the live bus worker, or of the next one while none runs. */
  gen: () => number;
  /** A bus worker runs. */
  up: () => boolean;
  /** The bus is down for good. */
  down: () => boolean;
  /** How many times a delivery in progress was told to stop. */
  interrupts: () => number;
  connect: BusController['connect'];
  /** Forgets a host connection, and detaches it from a running bus unless `silent`. */
  end: (id: string, silent?: boolean) => void;
}
