/*
 * The kernel's public types: its config, manifests, snapshots, events and
 * handles, and the error its API throws.
 */
import type {
  BusMetrics,
  DeliveryConfig,
  DurabilityDegraded,
  ContractsList,
  OnView,
  StartPosition,
  WatchOptions,
  RequestVia,
  TopicRef,
  TypedRecord,
  ErrorCode,
  Issue,
  Grants,
} from '@isoloop/protocol';
import type { AgentsConfig, AgentTool, KernelRequestOptions } from '../agents/agents';
import type { Inspector } from '../inspect/inspect';
import type { FallbackRender, SurfaceStats } from '../render/compositor';
import type { HostComponent } from '../render/registry';
import type { OnNavigate } from '../router/router';
import type { CrashReason, IsolateState } from '../supervisor/machine';
import type { Backoff } from '../supervisor/timers';
import type { SourceScheme } from './sources';

/** What `createKernel` takes: the workers, the topics, and how isolates are supervised. */
export type KernelConfig = {
  /**
   * The topics: `url` is the ES module the bus worker imports, `list` its
   * default export, imported by the host. Needs `workers.bus`. Without both
   * there is no bus worker: isolates get an unconnected port, and
   * `kernel.publish` rejects with `bus_unavailable`. Default: none.
   */
  contracts?: { url: string; list: ContractsList };
  /** The worker scripts' URLs, and the worker budget. */
  workers: {
    /** URL of the isolate bootstrap, the script every isolate worker starts from. Required. */
    isolateBootstrap: string;
    /** URL of the bus worker's script (`bus-worker.js`). Needed with `contracts`. Default: none. */
    bus?: string;
    /**
     * Soft worker count: going over it warns once (`workers:budget`) and never
     * blocks a spawn. Default 32.
     */
    budget?: number;
  };
  /** How crashed isolates and the bus worker are restarted. Defaults: one-for-one, 3 restarts in 60 s or 3 in a row after runs shorter than 60 s, backoff 250 ms × 2ⁿ capped at 4 s. */
  supervisor?: {
    /** `one-for-one` restarts the isolate that crashed; `never` fails it on its first crash. Default `one-for-one`. */
    strategy?: 'one-for-one' | 'never';
    /**
     * Restarts allowed before the isolate is `failed`, counted two ways: within `withinMs`,
     * and in a row after healthy runs (from `ready` to the last heartbeat) shorter than
     * `healthyAfterMs`. The crash past either count fails it. Default 3.
     */
    maxRestarts?: number;
    /** The sliding window, in ms, that counts restarts. Default 60 000 (60 s). */
    withinMs?: number;
    /**
     * The healthy run, in ms from `ready` to the last heartbeat, that clears the count of
     * short runs: a crash after a run this long starts a new count. It doesn't depend on
     * `withinMs`, and either may be the larger. A positive integer, with no upper limit;
     * any other value makes `createKernel` throw `invalid_config`. It applies to the bus
     * worker too. Default 60 000 (60 s).
     */
    healthyAfterMs?: number;
    /** The wait before each restart. Default `{ initialMs: 250, factor: 2, maxMs: 4000 }`. */
    backoff?: Partial<Backoff>;
  };
  /** How the host tells a busy or hung isolate from a working one. Defaults: 100 / 400 / 10 000 ms, ready timeout 10 000 ms. */
  heartbeat?: {
    /** How often each worker beats, in ms. Default 100. */
    everyMs?: number;
    /** No beat for this long marks the isolate `blocked`, in ms. Default 400. */
    blockedAfterMs?: number;
    /**
     * No beat for this long terminates the worker as `unresponsive`, in ms. Default 10 000 (10 s).
     * Time the page's main thread spent waiting for a CPU doesn't count, so a CPU-starved page
     * doesn't kill workers that are only slow. A silence of 3 × `killAfterMs` in wall-clock time
     * terminates the worker anyway.
     */
    killAfterMs?: number;
    /**
     * No `ready` this long after the spawn crashes it as `ready_timeout`, in ms. Default 10 000 (10 s).
     * Counted like `killAfterMs`: without the main thread's waits for a CPU, and at most
     * 3 × `readyTimeoutMs` in wall-clock time.
     */
    readyTimeoutMs?: number;
  };
  /** Stylesheets adopted into every surface's shadow root. Default: none. */
  styles?: readonly CSSStyleSheet[];
  /**
   * `frameBudgetMs`: DOM work per frame, in ms. Default 8. The first batch of
   * a frame always applies, so a frame does at most the budget plus one batch.
   */
  compositor?: { frameBudgetMs: number };
  /**
   * Host elements isolates may render by name, for example
   * `{ 'iso-button': { tag: 'ds-button', attributes: ['variant'] } }`.
   * Malformed entries make `createKernel` throw `invalid_config`. Default: none.
   */
  components?: Readonly<Record<string, HostComponent>>;
  /**
   * Whether the kernel takes part in routing. Default true. With false the
   * kernel adds no listeners, never publishes `isoloop.route.v1`, leaves link
   * clicks alone, and `navigate` rejects with `routing_disabled`.
   */
  routing?: boolean;
  /** The app's base path. Must match the host router's `basename`; `/x` hrefs resolve against it. Default `/`. */
  basePath?: string;
  /**
   * Decides a navigation from an isolate or a link click. Return `true` once
   * accepted (not when finished), `false` to refuse. Default:
   * `history.pushState` / `replaceState`.
   */
  onNavigate?: OnNavigate;
  /** Suspension. `maxConcurrentWakes`: at most this many suspended isolates start at once. Default 4. */
  suspend?: { maxConcurrentWakes?: number };
  /**
   * Development checks: the bus checks every schema output with
   * `structuredClone`, and the console warns about a `keepAwake()` hold older
   * than 10 minutes and about tags put into `document.head`. Default false.
   */
  dev?: boolean;
  /**
   * Tools for agents: which requestable topics agents may call through the
   * dev MCP or WebMCP. Without it nothing is exposed. Default: none.
   * @experimental
   */
  agents?: AgentsConfig;
  /** The bus's own settings. */
  bus?: {
    /**
     * How far behind the broker's record of what each subscriber handled may
     * be, in ms: one `commits` message per port per interval, earlier at half
     * a subscription's credit. An integer from 0 to 1,000; 0 is every task. A
     * crash can redeliver up to one interval of records. Default 100.
     */
    commitIntervalMs?: number;
    /**
     * How the bus groups records into deliveries. A subscription that got
     * nothing in the last `windowMs` gets a new record at once; while records
     * keep arriving, they wait for the rest of the window, or until `max` are
     * ready, and go out together. `windowMs` is an integer from 0 to 1,000
     * (default 1; 0 sends records as soon as they're appended, with no window), `max` from 1 to 1,000
     * (default 64). Browsers stretch the window to about 4 ms on a stream
     * that stays busy, because they raise a timer set from inside another
     * timer to at least 4 ms after a few rounds.
     * @experimental
     */
    delivery?: DeliveryConfig;
  };
  /**
   * Source schemes, by name: a manifest `src` of the form
   * `<scheme>:<rest>` is loaded in the worker by that scheme's loader module,
   * which gets `rest` and the scheme's `data`. A name starts with a lowercase
   * letter, then lowercase letters, digits and `-`; `http`, `https`, `blob`,
   * `data`, `file` and `isoloop` are reserved. A malformed or reserved entry, or `data` that doesn't survive
   * `structuredClone`, makes `createKernel` throw `invalid_config`. Default: none.
   * @example
   * ```ts
   * const kernel = createKernel({
   *   workers,
   *   sources: { mf: { loader: mfLoaderUrl, data: { remotes } } },
   * });
   * kernel.spawn({ id: 'editor', src: 'mf:editor/Editor.isolate' });
   * ```
   * @experimental
   */
  sources?: Readonly<Record<string, SourceScheme>>;
};

/** One isolate to spawn: `kernel.spawn` takes it. */
export type IsolateManifest = {
  /** The isolate's id, unique among the kernel's isolates. */
  id: string;
  /**
   * The isolate module's URL, resolved against the document; or
   * `<scheme>:<rest>` for a scheme registered in `KernelConfig.sources`,
   * loaded by that scheme's loader module in the worker. A `src` of the form
   * `<scheme>:<rest>`, without `//` after the colon, whose scheme is neither
   * registered nor `http`, `https`, `blob`, `data` or `file`, makes `spawn`
   * throw `invalid_manifest`.
   */
  src: string;
  /** Where the isolate renders. Without one, the isolate is headless. Default: none. */
  surface?: Element;
  /**
   * Passed to the isolate as `ctx.config`: any value that structured clone can
   * copy, so no functions. With one it can't copy, the isolate never starts:
   * it crashes with `spawn_failed` and fails past the restart limit. Default: none.
   */
  config?: unknown;
  /** The topics it may publish to and subscribe to, and its other grants. Default: none. */
  grants?: Grants;
  /** Renders the fallback shown once the isolate has `failed`. Default: a message and a Retry button. */
  fallback?: FallbackRender;
  /**
   * A named worker pool: the isolate shares one worker with every other
   * isolate naming the same pool, headless or visual. Pool members share an
   * event loop, globals and fate: a hang or crash restarts the pool. Visual
   * members also share one document, so they can read each other's DOM and
   * input: pool only trusted isolates, and keep widgets that handle secrets
   * on their own worker. Default: a worker of its own.
   */
  pool?: string;
  /**
   * Opt-in suspension. Default `'never'`. `'when-idle'` waits 60 s. Idle
   * means: no visible surface (headless counts as never visible), nothing
   * delivered for `afterMs`, no `ctx.keepAwake()` hold, and no host call or
   * publish waiting for an answer.
   */
  suspend?: 'never' | 'when-idle' | { whenIdle: { afterMs: number } };
  /**
   * After a bus restart, memory topics start empty and each subscription gets
   * `onReset`. `onReset: 'restart'` restarts the isolate instead. Default `'reset'`.
   */
  bus?: { onReset?: 'reset' | 'restart' };
};

/**
 * The codes a `KernelError` carries:
 * - `unsupported_browser`: the browser lacks a feature Isoloop needs; the message names them;
 * - `invalid_manifest`: a manifest without an `id` or `src`, with an empty `pool`, an id the kernel reserves, an unknown `suspend`, or a `src` whose scheme isn't registered in `sources` and isn't a URL scheme;
 * - `invalid_config`: a `KernelConfig` value out of range or malformed, or a pooled isolate holding `inspect`;
 * - `bus_failed`: the bus couldn't load its contracts, so nothing can start;
 * - `reserved_pool`: a `pool` name starting `balancer-`, which belongs to `@isoloop/balancer`;
 * - `balancer_exists`: a second balancer on a kernel that already has one;
 * - `not_exposable`: an `agents.expose` pattern matches a topic that can't be a tool (no `reply`, no `tool`, or a schema without Standard JSON Schema); the message names the topic. `@experimental`.
 */
export type KernelErrorCode =
  | 'unsupported_browser'
  /** A manifest without `id` or `src`, with an empty `pool`, a reserved id, an unknown `suspend`, or a `src` with an unknown scheme. */
  | 'invalid_manifest'
  | 'invalid_config'
  /** The bus couldn't load its contracts, so nothing can start. */
  | 'bus_failed'
  /** A `pool` name starting `balancer-`: those belong to `@isoloop/balancer`. */
  | 'reserved_pool'
  /** A second balancer on the same kernel: one balancer per kernel at a time. */
  | 'balancer_exists'
  /**
   * An `agents.expose` pattern matches a topic that can't be a tool: no
   * `reply`, no `tool`, or a schema without Standard JSON Schema. The
   * message names the topic.
   * @experimental
   */
  | 'not_exposable';

/** An error the kernel API throws, with a code to branch on. */
export class KernelError extends Error {
  /** What went wrong, to branch on. */
  readonly code: KernelErrorCode;
  /**
   * @param code What went wrong.
   * @param message A sentence for people, naming what to fix.
   */
  constructor(code: KernelErrorCode, message: string) {
    super(message);
    this.name = 'KernelError';
    this.code = code;
  }
}

/** One isolate as the kernel sees it now: `kernel.isolates()` and `handle.snapshot()`. */
export type IsolateSnapshot = {
  /** The isolate's id. */
  id: string;
  /** Where it is in its life. */
  state: IsolateState;
  /** The pool it runs in; absent for a worker of its own. */
  pool?: string;
  /** `performance.now()` of the last beat. */
  lastBeatAt: number;
  /**
   * How late its worker's last beat fired, past the heartbeat interval, in ms. A blocked worker sends no beat, so
   * this keeps the last beat's value (often 0) while a block lasts, and the late beat shows it only once the block
   * ends. To see a block in progress, read `state` and the time since `lastBeatAt`.
   */
  lagMs: number;
  /** Restarts after a crash since it was spawned. A manual restart doesn't count. */
  restarts: number;
  /** The last crash, while restarting or failed. */
  reason?: CrashReason;
  /** The last crash's message, while restarting or failed. */
  error?: string;
  /** Its surface's batches, for an isolate with a surface. */
  surface?: SurfaceStats;
  /** Messages dropped because their `v` or `t` was unknown. */
  dropped: number;
  /** Open `ctx.keepAwake()` holds, from the last beat, with their age and where they were taken. */
  holds?: { ageMs: number; stack?: string }[];
  /**
   * Milliseconds its worker spent running its code during the last beat's
   * interval. Absent before its first beat, and from runtimes that don't report it.
   */
  busyMs?: number;
};

/** A named pool now: `kernel.pools()`. */
export type PoolSnapshot = {
  /** The pool's name. */
  name: string;
  /** Isolates naming this pool, not stopped, in spawn order. */
  members: string[];
  /** True while the pool's worker runs. */
  running: boolean;
  /**
   * What the pool can do in effect: the union of its members' grants.
   * Members share a worker, so one member can reach another's bus port.
   */
  grants: Grants;
  /**
   * True when a member has a surface: the pool's visual members render into
   * one shared document, so `warning` is set.
   */
  sharesDocument: boolean;
  /** When `sharesDocument`: what that means for the members, in a sentence for people. */
  warning?: string;
};

/** The kernel's events and what each carries; `kernel.on(event, fn)` listens to one. */
export type KernelEvents = {
  /** An isolate moved from `prev` to `state`. */
  'isolate:state': { id: string; state: IsolateState; prev: IsolateState };
  /** An isolate is ready: its module loaded and it's about to run `start`. */
  'isolate:ready': { id: string };
  /** An isolate crashed. `pool`: its pool, when it's a pool member; a pool's members crash together. */
  'isolate:crash': { id: string; reason: CrashReason; message: string; pool?: string };
  /** Past the restart limit, or strategy `never`: the isolate stays down. */
  'isolate:failed': { id: string; reason: CrashReason; message: string; pool?: string };
  /** An isolate reported an error that wasn't fatal (`ctx.reportError(e, { fatal: false })`); it keeps running. */
  'isolate:error': { id: string; message: string };
  /**
   * One isolate's heartbeat, as it arrives: its worker's `lagMs` (how late this
   * beat fired, so a block shows in it only once the block ends and the beat
   * arrives) and, from runtimes that report it, its own `busyMs` for the interval
   * the beat covers. A pool's beat gives one event per member. `at` is the host's
   * `performance.now()` on receipt. Emitted only while someone listens, so
   * apps without a listener pay nothing. `@isoloop/balancer` reads every beat
   * through it rather than polling `isolates()`, which keeps only the latest.
   */
  'isolate:beat': { id: string; pool?: string; lagMs: number; busyMs?: number; at: number };
  /** More live workers than `workers.budget`. Emitted once per kernel. */
  'workers:budget': { live: number; budget: number };
  /**
   * `agents.expose` patterns that match no topic in the contracts. Emitted once, in the microtask after `createKernel`, so a
   * listener added right after it hears it.
   * @experimental
   */
  'agents:unmatched': { patterns: string[] };
  /** The bus worker loaded its contracts. `first` is false after a restart. */
  'bus:ready': { first: boolean };
  /** The bus worker crashed. The kernel restarts it, within the supervisor's restart limit. */
  'bus:crash': { reason: CrashReason; message: string };
  /**
   * The bus crashed twice while loading, so it started in safe mode: each
   * persistent topic's newest segment was set aside, renamed and kept.
   * `quarantined` lists them as `<topic>/<file>`.
   */
  'bus:recovered': { quarantined: string[] };
  /**
   * Persistent topics run in memory on this bus, so they won't survive a
   * reload. `another_tab`: another tab's bus holds the
   * origin's files; `no_sync_access`: OPFS sync access handles are missing;
   * `open_failed`: the files couldn't be opened.
   */
  'bus:durability_degraded': { reason: DurabilityDegraded };
  /**
   * The origin's storage is 80 % used, once per crossing. At
   * 100 % persistent publishes reject with `quota_exceeded`; memory topics
   * carry on.
   */
  'bus:quota': { usage: number; quota: number };
  /**
   * A source record a seed skipped: `map` threw or returned a promise
   * (`seed_async`), or the topic's schema rejected the result. It stays in `from`. At most 10 a second per topic; the rest
   * are counted in `bus:seeded`.
   */
  'bus:seed_rejected': {
    topic: string;
    from: string;
    offset: number;
    code: ErrorCode;
    issues: Issue[];
  };
  /** A seed ended and the topic opened: `copied` records, `rejected` skipped. */
  'bus:seeded': { topic: string; copied: number; rejected: number };
  /**
   * Persistent topics on disk that the contracts no longer list, and their
   * total size. They are kept, not opened; nothing is
   * deleted until `kernel.dropTopic`.
   */
  'bus:orphaned_topics': { names: string[]; bytes: number };
  /** A new bus worker is starting; running isolates get a new bus port. `restarts` counts them. */
  'bus:restart': { restarts: number };
  /**
   * The bus is down for good. With `code`, its contracts couldn't be used and
   * no isolate runs; with `reason`, it crashed past the restart limit and
   * isolates keep running with every publish rejected.
   */
  'bus:failed': { code?: ErrorCode; reason?: CrashReason; message: string };
  /** The bus's figures, sampled every second: topics, subscriptions and rejected publishes. */
  'bus:metrics': BusMetrics;
  /** `history.state` was too large for the route topic; it was published as `null`. */
  'route:state_dropped': { bytes: number };
  /** `onNavigate` threw; the navigate call rejected with `navigate_failed`. */
  'route:navigate_error': { from: string; href: string; error: string };
};

/** A kernel event's name. */
export type KernelEvent = keyof KernelEvents;

/** A spawned isolate, from `kernel.spawn`: its id, and its own controls. */
export interface IsolateHandle {
  /** The isolate's id, from its manifest. */
  readonly id: string;
  /**
   * The isolate as the kernel sees it now.
   * @returns The same as its entry in `kernel.isolates()`.
   * @throws `Error` once the isolate has been stopped.
   */
  snapshot(): IsolateSnapshot;
  /**
   * Stops the isolate, as `kernel.stop(id)` does.
   * @returns Resolves once its worker is gone.
   */
  stop(): Promise<void>;
  /**
   * Restarts the isolate, as `kernel.restart(id)` does.
   * @returns Resolves once the restart has started.
   */
  restart(): Promise<void>;
}

/** The kernel `createKernel` returns: it spawns and supervises isolates, and talks to the bus from the host. */
export interface Kernel {
  /**
   * Starts an isolate in a worker of its own, or in its `pool`'s worker.
   * @param manifest What to start and where it renders.
   * @returns Its handle. The isolate starts loading at once; `isolate:ready` follows.
   * @throws `KernelError` `invalid_manifest`, `reserved_pool`, `invalid_config`
   *   (a pooled isolate holding `inspect`) or `bus_failed`; `Error` when an
   *   isolate with the same id exists; a `DataCloneError` when `grants` can't
   *   be copied to a worker.
   */
  spawn(manifest: IsolateManifest): IsolateHandle;
  /**
   * Stops an isolate: its `onShutdown` handlers get the stop grace (1 s), then
   * its worker goes. The id is free at once: a `spawn` with it before then
   * starts when the old worker is gone.
   * @param id The isolate's id.
   * @returns Resolves once the worker is gone.
   * @throws `Error` for an unknown id.
   */
  stop(id: string): Promise<void>;
  /**
   * Restarts an isolate now, whatever its state, `failed` included, and
   * clears both of its restart counts: the restarts in `supervisor.withinMs`
   * and the crashes in a row after short runs. A restart after a crash doesn't
   * wait out the backoff, so a listener that calls this on every
   * `isolate:crash` restarts a broken isolate without a pause or a limit.
   * Called from a listener of the isolate's `stopped` event, it does nothing:
   * the stop wins.
   * @param id The isolate's id.
   * @returns Resolves once the restart has started.
   * @throws `Error` for an unknown id.
   */
  restart(id: string): Promise<void>;
  /**
   * Wakes a suspended isolate; a no-op otherwise.
   * @param id The isolate's id.
   * @returns Resolves once the wake is queued.
   * @throws `Error` for an unknown id.
   */
  resume(id: string): Promise<void>;
  /**
   * Publishes a record from the host: `kernel.publish(count, 1)`, or
   * `kernel.publish(prices, 102, { key: 'AAPL' })` with a key.
   * @param topic The topic, from the contracts.
   * @param value The record's value, checked against the topic's schema.
   * @param opts The record's `key`. Default: none.
   * @returns Resolves once the bus has appended the record.
   * @throws Rejects with a `BusError`: `forbidden` for `isoloop.*` topics,
   *   `bus_unavailable` without contracts, `not_encodable` for a value that
   *   can't be copied to the bus worker (a function, a DOM node), or the
   *   broker's code (`invalid`, `quota_exceeded`, …).
   */
  publish<In>(
    topic: TopicRef<In, any, any, any>,
    value: In,
    opts?: { key?: string },
  ): Promise<void>;
  /**
   * Deletes a persistent topic the contracts no longer list (see
   * `bus:orphaned_topics`).
   * @param name The topic's name.
   * @param opts `force`: delete it even when it holds seed records the topic
   *   rejected. Default false.
   * @returns Resolves once the topic's files are gone.
   * @throws Rejects with a `BusError`: `seed_pending` while a declared seed that
   *   reads it hasn't ended on this device, `invalid` for a topic the contracts
   *   list (or one holding rejected seed records, without `force`),
   *   `unknown_topic` when nothing is stored under the name, `bus_unavailable`
   *   without contracts.
   */
  dropTopic(name: string, opts?: { force?: boolean }): Promise<void>;
  /**
   * Requests from the host, the mirror of `bus.request`: appends a request
   * record with `req: { from: 'host', id, via }` and resolves with its reply.
   * The first reply the bus receives settles the request. Works on any
   * requestable topic, exposed to agents or not. An isolate that restarts
   * within the timeout gets the request when it subscribes with
   * `from: 'committed'` or `'earliest'`, and can answer it.
   * @param topic A topic with a `reply` schema.
   * @param value The request's value, checked against the topic's schema.
   * @param opts The key, the timeout, an abort signal and the `via` label.
   * @returns The reply's value, checked against the `reply` schema.
   * @throws Rejects with a `BusError`:
   * - `no_responder` at once when nothing could answer: the host has no
   *   responder for the topic (see {@link Kernel.respond}), and no isolate
   *   has a subscribe grant for it, or every one that has is stopped or
   *   `failed`. A positive check doesn't promise a reply;
   * - `timeout` after `timeoutMs` (default 30 s, the bus's);
   * - `aborted` when `signal` aborts;
   * - `dropped` at once when the topic's retention removed the request
   *   before the bus delivered it to any subscriber (a burst of more calls
   *   than the topic keeps);
   * - `not_encodable` when the value can't be copied to the bus worker (a
   *   function, a DOM node);
   * - `forbidden` for `isoloop.*` topics, `unknown_topic`, `not_requestable`,
   *   `invalid`, `reply_invalid` and `bus_unavailable`, as `bus.request` does.
   * @example
   * ```ts
   * // `quoteTool` is a topic with a `reply` schema; an isolate answers it with `bus.reply`.
   * import { quoteTool } from './contracts';
   *
   * const { vwap } = await kernel.request(quoteTool, { symbol: 'ACME' }, { timeoutMs: 5_000 });
   * ```
   * @experimental
   */
  request<In, ROut>(
    topic: TopicRef<In, any, any, ROut>,
    value: In,
    opts?: KernelRequestOptions,
  ): Promise<ROut>;
  /**
   * The tools exposed through `agents.expose`, with their JSON Schemas, made
   * once at `createKernel`. Transports list these and call them with
   * `kernel.request`.
   * @returns The tools, in contracts order. Empty without `agents`.
   * @experimental
   */
  tools(): readonly AgentTool[];
  /**
   * Answers a requestable topic from the host: each request on `topic`, from
   * `kernel.request` or an isolate's `bus.request`, runs `handler`, and what
   * it returns, or what its promise resolves with, is the reply, checked
   * against the topic's `reply` schema. The requests take the bus's usual
   * path, so the host's own requests to its responder are in the log too.
   *
   * Call it right after `createKernel`, before spawning isolates that
   * request the topic: the responder reads from `latest`, so a request
   * appended before it subscribes isn't delivered to it. A
   * `kernel.request` made right after it waits until the responder has
   * subscribed. The responder carries on through a bus restart with no
   * extra code.
   *
   * Handlers start as their requests arrive, several at once, and replies
   * go out in any order. Every handler must settle: one that never does
   * holds the responder's commit, and after about 1,000 later requests the
   * responder gets nothing more until it settles. A handler that throws or
   * rejects, or whose reply can't be copied to the bus worker (a function,
   * a `Symbol`, a DOM node), is logged with `console.error` and sends
   * nothing, so its caller times out; return a failure as a value the `reply` schema allows instead.
   * After a bus restart a handler may run twice for one request, so make
   * it idempotent by `id`, counting a run still in progress as taken.
   * @param topic A topic with a `reply` schema, not exposed to agents.
   * @param handler Called with the request's value, checked against the
   *   topic's schema, and the request: `id` (the caller's request id),
   *   `from` (the caller's isolate id, or `'host'`), `via` (the agent
   *   transport, when one made the call), the record's `key`, and `signal`,
   *   which aborts when the reply can no longer be delivered: when
   *   `kernel.destroy()` ends the bus, after the isolates have stopped, or when
   *   the bus worker that delivered the request dies. It doesn't abort when the caller times out or aborts, nor on
   *   `off()`. A handler that fails after `signal` aborted isn't logged.
   * @returns `off()`: the responder takes no new requests from then on, and
   *   the topic is free for a new `respond` at once. Handlers already
   *   running still send their replies. Calling it again does nothing.
   * @throws `BusError` at once, registering nothing: `forbidden` for
   *   `isoloop.*` topics, `bus_unavailable` without contracts,
   *   `unknown_topic`, `not_requestable` for a topic with no `reply`
   *   schema, and `invalid` when the topic already has a host responder or
   *   is exposed to agents (it's in {@link Kernel.tools}).
   * @example
   * ```ts
   * import { pageTopic } from './contracts';
   *
   * const off = kernel.respond(pageTopic, async (value, { signal }) => {
   *   return engine.page(value.offset, value.count, { signal });
   * });
   * ```
   * @experimental
   */
  respond<Out, RIn>(
    topic: TopicRef<any, Out, RIn, any>,
    handler: (
      value: Out,
      request: {
        id: string;
        from: string;
        via: RequestVia | undefined;
        key: string | undefined;
        signal: AbortSignal;
      },
    ) => RIn | Promise<RIn>,
  ): () => void;
  /**
   * Subscribes from the host. Records cross the main thread only here and in
   * {@link Kernel.respond}, for the topics it answers.
   * @param topic The topic, from the contracts.
   * @param fn Called with each record, in order. One that unsubscribes, calls
   *   `kernel.destroy()` or crashes the bus gets none of the records after it
   *   in the same delivery. After `kernel.destroy()`, records delivered later
   *   still reach it until `destroy()` resolves.
   * @param opts `from`: where to start. Default `latest`. After a bus restart,
   *   a running subscription to a memory topic gets what was published
   *   meanwhile, whatever its `from`, and a record can arrive twice.
   * @returns The function that unsubscribes.
   * @throws `Error` without contracts.
   */
  subscribe<Out>(
    topic: TopicRef<any, Out, any, any>,
    fn: (r: TypedRecord<Out>) => void,
    opts?: { from?: StartPosition },
  ): () => void;
  /**
   * A watcher skips values; use `subscribe` to get every record.
   *
   * Reads a topic's current value per key from the host, not its stream:
   * `onView` gets a snapshot first, the newest retained value of each key it
   * watches, then the keys that changed. When several values arrive for one
   * key between two views, only the newest is passed on. Records with no key
   * share the key `null`. A key leaves the view when retention removes its
   * newest record. The host's watches on one topic share one watch on the
   * bus. After a bus restart the watch carries on; a memory topic the restart
   * lost comes back empty, with every key it had in `changed`. Treat the
   * values as read-only; with `dev: true` they are deep-frozen, so a change
   * throws in strict code.
   *
   * The watch code loads on the first call, as a chunk of its own, so a page
   * that never calls `watch` doesn't carry it. `watch` still returns at once:
   * watches made while the chunk loads wait and start when it arrives, and
   * the function it returns drops a watch that hasn't started. If the chunk
   * fails to load, the error is logged, the waiting watches stay queued, and
   * the next `watch` loads it again and starts them.
   * @param topic The topic, from the contracts.
   * @param onView Called with the whole view and the keys that changed; the
   *   next view waits until it returns or its promise settles.
   * @param opts The keys to watch. Default: every key.
   * @returns The function that ends this watch.
   * @throws `Error` without contracts.
   * @experimental
   */
  watch<Out>(
    topic: TopicRef<any, Out, any, any>,
    onView: OnView<Out>,
    opts?: WatchOptions,
  ): () => void;
  /**
   * Listens to one of the kernel's events.
   * @param event The event's name, a key of `KernelEvents`.
   * @param fn Called with each event's data. If it throws, the error is logged
   *   with `console.error`: the other listeners still run, and the kernel
   *   carries on. An `async` listener's rejection isn't caught or logged: it
   *   reaches the page's `unhandledrejection` event.
   * @returns The function that stops listening.
   */
  on<E extends KernelEvent>(event: E, fn: (e: KernelEvents[E]) => void): () => void;
  /**
   * Every isolate not stopped, as the kernel sees it now.
   * @returns One snapshot per isolate, in spawn order.
   */
  isolates(): IsolateSnapshot[];
  /**
   * The named pools that have members.
   * @returns Each pool's members, whether its worker runs, and its members' grants together.
   */
  pools(): PoolSnapshot[];
  /**
   * A reader of the inspection feed: a snapshot of isolates, pools, the bus
   * and the last 200 events, then events as they happen, with beats and bus
   * metrics coalesced to about one a second. Costs nothing until a reader
   * listens, apart from the ring buffer of recent events the kernel always
   * keeps.
   * @returns A new reader; `close()` it when you're done.
   * @experimental
   */
  inspect(): Inspector;
  /**
   * Tells the kernel the host's router changed the URL: it republishes
   * `isoloop.route.v1` if `href` or `state` differ. Wire it once, for example
   * `router.subscribe(() => kernel.syncRoute())`. A no-op with routing off.
   */
  syncRoute(): void;
  /**
   * Stops every isolate and the bus, and removes the kernel's listeners.
   * Called from a {@link Kernel.subscribe} callback, or from a
   * {@link Kernel.respond} handler before its first `await`, it hands out none
   * of the records after it in the same delivery. The bus runs until the
   * isolates have stopped, those already stopping included. Records that reach
   * the page in that time, requests included, are still handed to `subscribe`
   * callbacks and `respond` handlers, the one that called `destroy()` included.
   * A record published shortly before the last isolate stops, such as the last
   * one an `onShutdown` handler publishes, can be lost, even when the isolate
   * awaits the publish. Once `destroy()` has resolved, no topic counts as
   * answered by the host for `no_responder`. A `publish`, `request` or
   * `dropTopic` that the bus hasn't answered by then rejects with a `BusError`
   * `bus_unavailable`, and so does a `publish` or `dropTopic` made later.
   * An isolate that is spawned while `destroy()` runs is ended too, without a
   * `stopped` event or its `onShutdown` handlers.
   * @returns Resolves once every isolate's worker is gone.
   */
  destroy(): Promise<void>;
  /**
   * @internal Test hooks; not part of the API. `messages()` counts what the
   * main thread received from isolate workers and the bus control port, by
   * type, to check that no topic record crosses the main thread.
   * `onSurfaceWrite(fn)` calls `fn` when the compositor starts and stops
   * writing to surfaces, to check that only the compositor writes there.
   */
  readonly debug: {
    crashBus(): void;
    messages(): Record<string, number>;
    /** Live workers, a pool counting once, and each running pool's members. */
    workers(): { live: number; pools: Record<string, readonly string[]> };
    onSurfaceWrite(fn: (phase: 'start' | 'end') => void): () => void;
  };
}
