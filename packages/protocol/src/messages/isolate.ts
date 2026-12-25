import { envelopeGuard, type Envelope, type MessageTypes } from './envelope';
import type { CallResult, ErrorPayload } from '../errors/errors';
import type { SerializedEvent } from './events';
import type { Grants } from '../topics/grants';

/** Why the host asks an isolate to shut down. `suspend` keeps its offsets, to replay what it missed on waking. */
export type ShutdownReason = 'stop' | 'restart' | 'suspend';

/** Calls an isolate can make to the host (design §4.7). */
export type HostMethod = 'measure' | 'focus' | 'navigate' | 'scrollIntoView' | 'requestCanvas';

/** What `measure` returns: a node's box relative to its surface, in CSS pixels. */
export type Rect = { x: number; y: number; width: number; height: number };

/** First message to an isolate. The host's half of the version handshake. */
export type InitPayload = {
  isolateId: string;
  /** Protocol versions the host accepts. */
  protocol: { min: number; max: number };
  /** `isoloop-dom@1`, or `none` (headless). */
  renderFmt: string;
  /** `manifest.config`, passed through. */
  config: unknown;
  grants: Grants;
  /** Transferred. */
  busPort: MessagePort;
  heartbeatMs: number;
  /**
   * The isolate module's URL, imported by the bootstrap; or, with `source`,
   * the manifest's `<scheme>:<rest>` as written.
   */
  src: string;
  /**
   * Set when `src` names a source scheme: the bootstrap imports
   * `loader` (once per worker) and calls its `load(rest, data)` in place of
   * `import(src)`. @experimental
   */
  source?: InitSource;
  /**
   * Set when the isolate wakes from suspension (ADR 0001): its `latest`
   * subscriptions start from `committed` instead, so it replays what it missed.
   */
  wake?: boolean;
  /** `KernelConfig.bus.commitIntervalMs` (ADR 0016, decision 1). Default 100. */
  commitIntervalMs?: number;
  /** `KernelConfig.dev`: the runtime deep-freezes the values a watch hands over (ADR 0023, point 40). Default `false`. */
  dev?: boolean;
  /**
   * A pool member's token: it names this instance of the member, and is the
   * same on the bus's `attach` for it. The pool's hub repeats it in the
   * member's `join` and `leave`, so a late `leave` from an instance that
   * restarted can't end the new instance's watches. Absent in an own worker.
   * @experimental
   */
  token?: string;
};

/** How the bootstrap loads a scheme `src`. @experimental */
export type InitSource = {
  /** The scheme's name, as registered in `KernelConfig.sources`. */
  scheme: string;
  /** The loader module's absolute URL. */
  loader: string;
  /** What follows `<scheme>:` in `src`. */
  rest: string;
  /** The scheme's data, passed to `load` as its second argument. */
  data: unknown;
};

/** What a beat says about whether the isolate could be suspended (ADR 0001). */
export type IdleReport = {
  /** Time since the bus last delivered a record to this isolate. */
  sinceDeliveryMs: number;
  /** Host calls, publishes and requests waiting for an answer. */
  inFlight: number;
  /** Open `ctx.keepAwake()` holds: age and where they were taken. */
  holds: { ageMs: number; stack?: string }[];
  /**
   * Milliseconds the worker spent running this isolate's code since the last
   * beat (ADR 0017): what the runtime dispatched to it and the callbacks it
   * registered. A pool's shared framework render is split equally among the
   * members whose roots it touched. Promise continuations, other schedulers
   * and the worker's shared work (garbage collection) aren't counted; they
   * show only in `lagMs`. Absent from runtimes before it.
   */
  busyMs?: number;
};

/** The longest `block` a runtime runs; a longer one is cut to this (ADR 0020, decision 4). */
export const MAX_BLOCK_MS = 10_000;

/** Isolate port: host → isolate. */
export type HostToIsolate =
  | Envelope<'init', InitPayload>
  | Envelope<'event', SerializedEvent>
  | Envelope<'result', CallResult>
  | Envelope<'shutdown', { reason: ShutdownReason; graceMs: number }>
  /** New bus port after a bus restart (ADR 0007). */
  | Envelope<'reattach', { busPort: MessagePort }>
  /**
   * Busy-loops the isolate's worker for `ms` (at most `MAX_BLOCK_MS`), so a
   * developer can watch containment work: the beat goes late and the
   * supervisor acts (ADR 0020, decision 4). For a pool member it blocks the
   * whole worker, as a real busy loop would. The host sends it only for
   * inspect access (the `inspect` port, or an `Inspector`). Runtimes before
   * it ignore it. @experimental
   */
  | Envelope<'block', { ms: number }>
  /**
   * The isolate's `inspect` port (ADR 0020, decision 6), sent once after
   * `init` to an isolate holding `inspect: true`. The bus never carries it,
   * so it keeps working while the bus restarts. Its messages are
   * `IsolateToInspect` and `InspectToIsolate`. Runtimes before it ignore it.
   * @experimental
   */
  | Envelope<'inspect', { port: MessagePort }>
  /**
   * The pool's hub port: one bus connection for the whole pool worker, which
   * carries its members' watches (`watch`, `view`, `seen`, `unwatch`) and
   * their `join` and `leave`. Sent to a pool worker once it starts, before
   * its first `init`, and again with `reattach` after a bus restart, with
   * the new bus's port. Names no `isolate`: it's the worker's, not a
   * member's. Runtimes before it ignore it. @experimental
   */
  | Envelope<'hub', { pool: string; port: MessagePort; reattach?: true }>;

/** Isolate port: isolate → host. */
export type IsolateToHost =
  /** The isolate's half of the handshake: what it actually runs. */
  | Envelope<
      'ready',
      {
        runtime: string;
        adapter: string;
        renderFmt: string;
        /** The Isoloop `major.minor` the isolate was built against, from `defineIsolate` (ADR 0012). */
        requires?: string;
        /**
         * True when the worker started from `@isoloop/runtime/worker`, the tiny
         * entry no chunk imports. Only such a worker can start from a URL with
         * a fragment of its own without loading the bootstrap twice, which is
         * what memory per isolate needs (ADR 0020, decision 4). Runtimes
         * before it leave it out.
         */
        entry?: true;
      }
    >
  /**
   * `styles`: stylesheets the isolate added since its last patch, applied
   * before `batch` (design §4.8). `head`: tags first inserted into the
   * worker's `document.head` since then, which the bridge doesn't render
   * (React 19 hoists `<title>` there); the host warns in `dev`.
   */
  | Envelope<'patch', { fmt: string; batch: unknown; styles?: string[]; head?: string[] }>
  | Envelope<'call', { method: HostMethod; args: unknown[] }>
  /**
   * `idle`: an own worker's isolate. `members`: a pool's members, by isolate
   * id (M2c); a pool suspends only as a whole (ADR 0001).
   */
  | Envelope<'beat', { lagMs: number; idle?: IdleReport; members?: Record<string, IdleReport> }>
  | Envelope<'error', ErrorPayload>
  /** Last message after `shutdown`: handlers ran, the host may terminate now (design §7.6). */
  | Envelope<'bye', Record<string, never>>;

export const HOST_TO_ISOLATE: MessageTypes<HostToIsolate> = {
  init: true,
  event: true,
  result: true,
  shutdown: true,
  reattach: true,
  block: true,
  inspect: true,
  hub: true,
};

export const ISOLATE_TO_HOST: MessageTypes<IsolateToHost> = {
  ready: true,
  patch: true,
  call: true,
  beat: true,
  error: true,
  bye: true,
};

export const isHostToIsolate: (x: unknown) => x is HostToIsolate =
  envelopeGuard<HostToIsolate>(HOST_TO_ISOLATE);

export const isIsolateToHost: (x: unknown) => x is IsolateToHost =
  envelopeGuard<IsolateToHost>(ISOLATE_TO_HOST);
