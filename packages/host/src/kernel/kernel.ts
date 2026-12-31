/*
 * The public façade (design §4.1): spawn, stop, restart, events and
 * snapshots. Wiring only; the decisions live in the supervisor, the DOM writes
 * in the compositor.
 */
import {
  commitIntervalProblem,
  DEFAULT_COMMIT_INTERVAL_MS,
  ROUTE_KEY,
  routeTopic,
  type IdleReport,
  type HostToIsolate,
} from '@isoloop/protocol';
import { agentsConfigProblem, buildTools, type AgentTool } from '../agents/agents';
import { createBusController } from '../bus/controller';
import { HOST_CONNECTION_PREFIX, unavailable, type BusController } from '../bus/controller-types';
import { createCompositor } from '../render/compositor';
import {
  configProblem,
  DEFAULT_GRANTS,
  manifestProblem,
  RESERVED_POOL_PREFIX,
  supervisorConfig,
  type Problem,
} from './config-rules';
import { createBusCalls } from './bus-calls';
import { missingFeatures } from './features';
import { createHostCalls, type HostCalls } from './host-calls';
import { createInspection } from './inspection';
import { serveInspectPort } from '../inspect/inspect';
import {
  KernelError,
  type KernelConfig,
  type IsolateManifest,
  type KernelEvents,
  type KernelEvent,
  type IsolateHandle,
  type Kernel,
} from './kernel-types';
import { createLoader, type LoadedWorker, type LoadOptions } from './loader';
import { createMessages, type Messages } from './messages';
import { createIsoloopDomBridge, ISOLOOP_DOM_FMT } from '../render/isoloop-dom';
import { createRouter, type Router } from '../router/router';
import { createSleep, type Sleep } from './sleep';
import { createRegistry, type ComponentRegistry } from '../render/registry';
import { createHostLag } from '../supervisor/timers';
import { sourcesProblem, srcKind, type SourceScheme } from './sources';
import {
  initialSupervision,
  step,
  type IsolateSupervision,
  type SupervisorEffect,
  type SupervisorInput,
} from '../supervisor/machine';

/** `bus:quota` fires once storage use reaches this share of the quota. */
const QUOTA_WARN = 0.8;

type Slot = {
  manifest: IsolateManifest;
  sup: IsolateSupervision;
  loaded: LoadedWorker | null;
  timer: ReturnType<typeof setTimeout> | undefined;
  /** Terminates a worker that outlives its shutdown grace. */
  graceTimer: ReturnType<typeof setTimeout> | undefined;
  /** Settled once the worker is gone. */
  closed: Promise<void>;
  onClosed: () => void;
  /** The render format of its `ready`. Only `messages.ts` writes it. */
  readonly fmt: string | undefined;
  /** From the last beat. Only `messages.ts` writes it. */
  readonly idle: IdleReport | undefined;
  /** Messages dropped so far. Only `messages.ts` writes it. */
  readonly dropped: number;
  /** Warned of a long keepAwake(). Only `messages.ts` writes it. */
  readonly warnedHold: boolean;
  /** Warned of tags in `document.head`. Only `messages.ts` writes it. */
  readonly warnedHead: boolean;
  /** Canvases handed over. Only `host-calls.ts` writes it. */
  readonly canvases: WeakSet<HTMLCanvasElement>;
  /** Resize observers on those canvases. Only `host-calls.ts` writes it. */
  readonly observers: ResizeObserver[];
  /** Starts once the last worker with its id is gone (`startAfter`). */
  waiting: boolean;
  /** Ends the `inspect` port of this worker (ADR 0020, decision 6), for an isolate holding `inspect`. */
  inspectEnd: (() => void) | undefined;
  /**
   * A pool member's instance token (ADR 0023, point 36): new at each start,
   * kept across a bus restart's reattach, since that's the same instance.
   */
  token: string | undefined;
};

/** Throws what a config or manifest rule found, if anything. */
function refuse(p: Problem | undefined): void {
  if (p) throw new KernelError(p.code, p.message);
}

// How often the supervisor judges heartbeats and timeouts (plan m1-kernel, task 2).
const TICK_MS = 50;

/**
 * Creates the kernel: it starts the bus worker, then starts, watches and
 * restarts each isolate you spawn.
 * @param config The workers, the contracts, and how isolates are supervised.
 * @returns The kernel.
 * @throws `KernelError` `unsupported_browser` when the browser lacks something
 *   Isoloop needs, `invalid_config` for a malformed option, and
 *   `not_exposable` when `agents.expose` matches a topic that can't be a tool.
 * @example
 * ```ts
 * import { createKernel } from '@isoloop/host';
 * import workers from 'virtual:isoloop/workers';
 * import list from './contracts';
 * import contractsUrl from './contracts?isolate';
 * import cart from './cart?isolate';
 *
 * const kernel = createKernel({ contracts: { url: contractsUrl, list }, workers });
 * kernel.spawn({ id: 'cart', src: cart, surface: document.querySelector('#cart')! });
 * ```
 */
export function createKernel(config: KernelConfig): Kernel {
  const missing = missingFeatures();
  if (missing.length > 0)
    throw new KernelError(
      'unsupported_browser',
      `This browser lacks what Isoloop needs: ${missing.join(', ')}. See ADR 0009 rule 7 for the minimum versions.`,
    );
  let registry: ComponentRegistry;
  try {
    registry = createRegistry({ components: config.components ?? {} });
  } catch (error) {
    throw new KernelError('invalid_config', error instanceof Error ? error.message : String(error));
  }
  refuse(configProblem(config, { commitInterval: commitIntervalProblem, sources: sourcesProblem }));
  const sources: Readonly<Record<string, SourceScheme>> = { ...config.sources };
  /** A scheme `src`'s loader and data for `init` (ADR 0027, point 3). */
  const sourceFor = (src: string): Pick<LoadOptions, 'source'> => {
    const kind = srcKind(src, sources);
    if (kind.kind !== 'scheme') return {};
    const scheme = sources[kind.scheme];
    if (scheme === undefined) return {};
    return {
      source: {
        scheme: kind.scheme,
        rest: kind.rest,
        loader: scheme.loader,
        data: scheme.data ?? null,
      },
    };
  };
  let tools: readonly AgentTool[] = [];
  let unmatched: string[] = [];
  if (config.agents !== undefined) {
    const problem = agentsConfigProblem(config.agents);
    if (problem) throw new KernelError('invalid_config', problem);
    const built = buildTools(config.contracts?.list, config.agents);
    if (!built.ok) throw new KernelError('not_exposable', built.message);
    tools = built.tools;
    unmatched = built.unmatched;
  }
  /** Contracts topics by name, for `kernel.request`'s checks. */
  const topicsByName = new Map((config.contracts?.list.topics ?? []).map((t) => [t.name, t]));
  const commitIntervalMs = config.bus?.commitIntervalMs ?? DEFAULT_COMMIT_INTERVAL_MS;
  const everyMs = config.heartbeat?.everyMs ?? 100;
  const cfg = supervisorConfig(config);
  /** How late the supervision tick fired, summed: the kill and ready timers leave it out. */
  const hostLag = createHostLag(TICK_MS, performance.now());
  const slots = new Map<string, Slot>();
  /**
   * Isolates whose worker is still shutting down, by id: stopped ones, and
   * suspended ones. The next worker for the id starts once this one is gone:
   * the bus connection, the pool member and the surface all go by the id.
   */
  const closing = new Map<string, Slot>();
  const listeners: { [E in KernelEvent]: Set<(e: KernelEvents[E]) => void> } = {
    'isolate:state': new Set(),
    'isolate:ready': new Set(),
    'isolate:crash': new Set(),
    'isolate:failed': new Set(),
    'isolate:error': new Set(),
    'isolate:beat': new Set(),
    'workers:budget': new Set(),
    'agents:unmatched': new Set(),
    'bus:ready': new Set(),
    'bus:crash': new Set(),
    'bus:recovered': new Set(),
    'bus:durability_degraded': new Set(),
    'bus:quota': new Set(),
    'bus:seed_rejected': new Set(),
    'bus:seeded': new Set(),
    'bus:orphaned_topics': new Set(),
    'bus:restart': new Set(),
    'bus:failed': new Set(),
    'bus:metrics': new Set(),
    'route:state_dropped': new Set(),
    'route:navigate_error': new Set(),
  };
  const budget = config.workers.budget ?? 32;
  let warnedBudget = false;
  const surfaceWrites = new Set<(phase: 'start' | 'end') => void>();
  const compositor = createCompositor({
    onWrite: (phase) => {
      for (const fn of surfaceWrites) fn(phase);
    },
    ...(config.styles ? { styles: config.styles } : {}),
    ...(config.compositor ? { frameBudgetMs: config.compositor.frameBudgetMs } : {}),
  });

  const {
    feed: inspectFeed,
    snapshot,
    pools,
  } = createInspection({
    config,
    sources,
    slots,
    compositor,
    controller: () => controller,
    running: () => loader.pools(),
    kernel: () => kernel,
    feed: (slot, input) => feed(slot, input),
  });

  const emit = <E extends KernelEvent>(event: E, data: KernelEvents[E]): void => {
    inspectFeed.event(event, data);
    for (const fn of listeners[event]) {
      try {
        fn(data);
      } catch (err) {
        // A listener's bug mustn't stop the other listeners or the kernel.
        console.error(`[isoloop] kernel.on('${event}') listener threw`, err);
      }
    }
  };

  if (unmatched.length > 0) {
    const patterns = unmatched;
    console.warn(
      `Isoloop: agents.expose ${patterns.map((p) => JSON.stringify(p)).join(', ')} match${patterns.length === 1 ? 'es' : ''} no topic in the contracts`,
    );
    queueMicrotask(() => emit('agents:unmatched', { patterns: [...patterns] }));
  }

  const post = (slot: Slot, msg: HostToIsolate, transfer: Transferable[] = []): void => {
    slot.loaded?.post(msg, transfer);
  };

  /** Messages the main thread received, by type: the I7 test hook (`kernel.debug`). */
  const received: Record<string, number> = {};
  /** Pool members share a worker, so each of its messages reaches several listeners: count it once. */
  const counted = new WeakSet<Event>();
  const count = (msg: unknown): void => {
    const t: unknown = typeof msg === 'object' && msg !== null ? Reflect.get(msg, 't') : undefined;
    const k = typeof t === 'string' ? t : '?';
    received[k] = (received[k] ?? 0) + 1;
  };

  const terminate = (slot: Slot): void => {
    clearTimeout(slot.graceTimer);
    slot.graceTimer = undefined;
    calls.ended(slot);
    slot.inspectEnd?.();
    slot.inspectEnd = undefined;
    if (!slot.loaded) return;
    // First, since the last member's end also ends its pool's hub (ADR 0023, point 42).
    // Records wake a suspended headless isolate (ADR 0001); visual or headless, its
    // watched topics keep their snapshot maps for its wake (ADR 0023, point 45).
    controller?.detach(slot.manifest.id, {
      wake: slot.sup.state === 'suspended' && !slot.manifest.surface,
      suspended: slot.sup.state === 'suspended',
    });
    slot.loaded.terminate();
    slot.loaded = null;
    if (closing.get(slot.manifest.id) === slot) closing.delete(slot.manifest.id);
    slot.onClosed();
  };

  const shutdown = (slot: Slot, graceMs: number, reason: 'stop' | 'suspend' = 'stop'): void => {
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
      controller?.connectHub(pool, (port, reattach) => {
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
  /** Live workers: a pool counts once (ADR 0001). */
  const live = (): number => loader.workers();

  const run = (slot: Slot, effects: SupervisorEffect[]): void => {
    const id = slot.manifest.id;
    for (const fx of effects) {
      switch (fx.k) {
        case 'terminate':
          terminate(slot);
          break;
        case 'shutdown':
          shutdown(slot, fx.graceMs);
          break;
        case 'suspend':
          compositor.freeze(id);
          shutdown(slot, fx.graceMs, 'suspend');
          break;
        case 'wake':
          sleep.wake(slot);
          break;
        case 'spawn':
          clearTimeout(slot.timer);
          slot.timer = setTimeout(() => {
            slot.timer = undefined;
            // A stop while waiting wins.
            if (slot.sup.state === 'restarting') start(slot);
          }, fx.afterMs);
          break;
        case 'showBusy':
        case 'hideBusy':
          compositor.busy(id, fx.k === 'showBusy');
          break;
        case 'showFallback':
          compositor.fallback(
            id,
            {
              id,
              reason: fx.reason,
              message: fx.message,
              respawn: () => {
                if (slots.get(id) === slot) feed(slot, { k: 'respawn' });
              },
            },
            slot.manifest.fallback,
          );
          break;
        case 'hideFallback':
          compositor.fallback(id, null);
          break;
        case 'emit':
          switch (fx.event) {
            case 'isolate:state':
              emit(fx.event, { id, ...fx.data });
              break;
            case 'isolate:ready':
              emit(fx.event, { id });
              break;
            case 'isolate:crash':
            case 'isolate:failed':
              emit(fx.event, {
                id,
                ...fx.data,
                ...(slot.manifest.pool === undefined ? {} : { pool: slot.manifest.pool }),
              });
              break;
            case 'isolate:error':
              emit(fx.event, { id, ...fx.data });
              break;
          }
          break;
      }
    }
  };

  const feed = (slot: Slot, input: SupervisorInput): void => {
    const loaded = slot.loaded;
    const { s, effects } = step(slot.sup, input, cfg, hostLag.total());
    slot.sup = s;
    run(slot, effects);
    // A member that crashed with its pool doesn't pass the crash on: poolFate
    // is already going through the others, with the message they all share.
    if (loaded?.pool !== undefined && input.k !== 'poolCrash')
      poolFate(slot, loaded, input, effects);
  };

  /**
   * A pool's members share fate (M2c, ADR 0001). When one crashes for a
   * reason that is the worker's (it stopped beating, or the worker itself
   * errored), every other member on that worker crashes with it, so the
   * worker is terminated with its last member and they all restart in a new
   * one, each replaying from its committed offsets. A member's own fatal
   * error, ready timeout or version mismatch stays that member's: it leaves
   * the pool alone.
   */
  const poolFate = (
    slot: Slot,
    loaded: LoadedWorker,
    input: SupervisorInput,
    effects: SupervisorEffect[],
  ): void => {
    for (const fx of effects) {
      if (fx.k !== 'emit' || fx.event !== 'isolate:crash') continue;
      const { reason, message } = fx.data;
      if (reason !== 'unresponsive' && reason !== 'worker_error') return;
      const at = performance.now();
      // The worker's failure already says so, and names no member: the kernel
      // can't know which caused it. Only a kill names the one it was aimed at.
      const killed = input.k === 'workerError' && input.pool === undefined;
      const why = killed
        ? `pool "${loaded.pool}" restarted: "${slot.manifest.id}" took the worker down (${message})`
        : message;
      for (const other of slots.values())
        if (other !== slot && other.loaded?.worker === loaded.worker) {
          feed(other, { k: 'poolCrash', at, reason, message: why });
          // One still shutting down for suspension didn't crash, but its worker is gone.
          terminate(other);
        }
      return;
    }
  };

  const calls: HostCalls = createHostCalls(compositor, () => router);
  const messages: Messages<Slot> = createMessages({
    config,
    slots,
    closing,
    compositor,
    loader,
    calls,
    feed,
    terminate,
    beat: (slot, id, lagMs, at) => {
      if (listeners['isolate:beat'].size === 0 && !inspectFeed.live) return;
      const pool = slot.manifest.pool;
      const busyMs = slot.idle?.busyMs;
      const beat = {
        id,
        ...(pool === undefined ? {} : { pool }),
        lagMs,
        ...(busyMs === undefined ? {} : { busyMs }),
        at,
      };
      emit('isolate:beat', beat);
      if (inspectFeed.live) inspectFeed.beat(beat);
    },
  });

  /**
   * Starts `slot` when `prev`'s worker is gone, once however often it's asked
   * meanwhile: a second start would skip the backoff if the first one failed.
   */
  const startAfter = (slot: Slot, prev: Slot): void => {
    if (slot.waiting) return;
    slot.waiting = true;
    void prev.closed.then(() => {
      if (!slot.waiting || slots.get(slot.manifest.id) !== slot) return;
      slot.waiting = false;
      if (slot.sup.state === 'restarting') start(slot);
      // Asleep: through the wake queue again, with its whole pool.
      else feed(slot, { k: 'wake' });
    });
  };

  const start = (slot: Slot, o: { wake?: boolean } = {}): void => {
    const { manifest } = slot;
    // However it starts, it no longer waits to wake: a restart takes it out of the queue.
    sleep.started(slot);
    // The last worker with this id, stopped or suspended, hasn't said `bye`:
    // start after it, so that its end can't be this one's, nor end this one's
    // bus connection or pool member. Waits at most the stop grace (`stopGraceMs`).
    const prev = closing.get(manifest.id);
    if (prev) {
      startAfter(slot, prev);
      return;
    }
    slot.waiting = false;
    messages.started(slot);
    if (manifest.surface) {
      compositor.reset(manifest.id, bridgeFor(manifest.id));
    }
    const grants = manifest.grants ?? DEFAULT_GRANTS;
    // Each start of a pool member is a new instance, with a token of its own.
    slot.token = manifest.pool === undefined ? undefined : `t${++tokens}`;
    const member =
      manifest.pool === undefined || slot.token === undefined
        ? {}
        : { pool: manifest.pool, token: slot.token };
    const busPort = controller
      ? controller.connect(manifest.id, grants, member)
      : new MessageChannel().port2; // no bus worker: an unconnected port
    let loaded: LoadedWorker;
    try {
      loaded = loader.load({
        bootstrapUrl: config.workers.isolateBootstrap,
        id: manifest.id,
        src: manifest.src,
        config: manifest.config ?? null,
        grants,
        renderFmt: manifest.surface ? ISOLOOP_DOM_FMT : 'none',
        heartbeatMs: everyMs,
        commitIntervalMs,
        busPort,
        ...(o.wake ? { wake: true } : {}),
        ...(manifest.pool === undefined ? {} : { pool: manifest.pool }),
        ...(config.dev ? { dev: true } : {}),
        ...sourceFor(manifest.src),
        ...(slot.token === undefined ? {} : { token: slot.token }),
      });
    } catch (err) {
      controller?.detach(manifest.id);
      // Free memory before the retry: suspend every idle suspendable isolate (ADR 0001).
      const at = performance.now();
      for (const other of slots.values())
        if (other !== slot && sleep.idle(other, at)) feed(other, { k: 'suspend' });
      const message = err instanceof Error ? err.message : String(err);
      feed(slot, { k: 'spawnFailed', at: performance.now(), message });
      return;
    }
    loaded.worker.addEventListener('message', (e: MessageEvent<unknown>) => {
      if (!counted.has(e)) {
        counted.add(e);
        count(e.data);
      }
      if (slot.loaded === loaded && loaded.mine(e.data)) messages.take(slot, e.data);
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
      slot.inspectEnd = serveInspectPort(port1, inspectFeed.open());
      loaded.post({ v: 1, t: 'inspect', p: { port: port2 } }, [port2]);
    }
    slot.closed = new Promise((resolve) => {
      slot.onClosed = resolve;
    });
    feed(slot, { k: 'spawned', at: performance.now() });
    const n = live();
    if (n > budget && !warnedBudget) {
      warnedBudget = true;
      console.warn(
        `Isoloop: ${n} isolate workers are running, more than the budget of ${budget}. Each worker has its own heap; see ADR 0001.`,
      );
      emit('workers:budget', { live: n, budget });
    }
  };

  /**
   * The bus worker (ADR 0005, ADR 0007), started before any isolate. After a
   * bus restart each running isolate gets a new port (`reattach`) and keeps
   * running, unless its manifest asks to be restarted.
   */
  let contractsFailed = false;
  const controller: BusController | undefined =
    config.contracts && config.workers.bus
      ? createBusController({
          workerUrl: config.workers.bus,
          contracts: config.contracts,
          heartbeatMs: everyMs,
          commitIntervalMs,
          ...(config.bus?.delivery ? { delivery: config.bus.delivery } : {}),
          supervisor: cfg,
          hostLagMs: () => hostLag.total(),
          dev: config.dev ?? false,
          onControlMessage: (m) => count(m),
          events: {
            ready: (first) => {
              emit('bus:ready', { first });
              // The new bus starts with an empty route topic (ADR 0002, ADR 0007).
              if (!first) void router?.sync(true);
              // It also forgot what suspended isolates were waiting for: wake the headless ones.
              if (!first)
                for (const slot of slots.values())
                  if (!slot.manifest.surface) feed(slot, { k: 'wake' });
            },
            crash: (reason, message) => emit('bus:crash', { reason, message }),
            recovered: (quarantined) => emit('bus:recovered', { quarantined }),
            degraded: (reason) => emit('bus:durability_degraded', { reason }),
            orphaned: (names, bytes) => emit('bus:orphaned_topics', { names, bytes }),
            seed: (e) => {
              if (e.kind === 'seeded') {
                emit('bus:seeded', { topic: e.topic, copied: e.copied, rejected: e.rejected });
              } else {
                const { topic, from, offset, code, issues } = e;
                emit('bus:seed_rejected', { topic, from, offset, code, issues });
              }
            },
            restart: (restarts) => emit('bus:restart', { restarts }),
            metrics: (m) => {
              sleep.warnLossy(m.subscriptions);
              if (m.storage && m.storage.quota > 0) {
                const high = m.storage.usage >= m.storage.quota * QUOTA_WARN;
                if (high && !quotaWarned) emit('bus:quota', m.storage);
                quotaWarned = high;
              }
              routeWatched = m.subscriptions.some(
                (x) =>
                  x.topic === routeTopic.name && !x.consumer.startsWith(HOST_CONNECTION_PREFIX),
              );
              inspectFeed.metrics(m);
              emit('bus:metrics', m);
            },
            failed: (f) => {
              emit('bus:failed', f);
              if (!('code' in f)) return;
              // Nothing can run without contracts: fail every isolate, accept no new ones.
              contractsFailed = true;
              const at = performance.now();
              for (const slot of slots.values())
                feed(slot, { k: 'busFailed', at, message: `bus: ${f.code}: ${f.message}` });
            },
            wake: (id) => {
              const slot = slots.get(id);
              // Visual isolates wake only when seen (ADR 0001).
              if (slot && !slot.manifest.surface) feed(slot, { k: 'wake' });
            },
            reattach: (id) => {
              const slot = slots.get(id);
              if (!slot?.loaded || !controller) return;
              if (slot.manifest.bus?.onReset === 'restart' && controller.state !== 'failed') {
                feed(slot, { k: 'respawn' });
                return;
              }
              const port = controller.connect(id, slot.manifest.grants ?? DEFAULT_GRANTS, {
                reattach: true,
                // The same instance, so the same token (ADR 0023, point 36).
                ...(slot.manifest.pool === undefined || slot.token === undefined
                  ? {}
                  : { pool: slot.manifest.pool, token: slot.token }),
              });
              slot.loaded.post({ v: 1, t: 'reattach', p: { busPort: port } }, [port]);
            },
          },
        })
      : undefined;

  /** From the last metrics: an isolate subscribes to the route topic (for the basePath warning). */
  let routeWatched = false;
  /** `bus:quota` was emitted and storage use hasn't dropped below the mark since. */
  let quotaWarned = false;
  const router: Router | undefined =
    config.routing === false
      ? undefined
      : createRouter({
          ...(config.basePath === undefined ? {} : { basePath: config.basePath }),
          ...(config.onNavigate ? { onNavigate: config.onNavigate } : {}),
          publish: (value) =>
            controller
              ? controller.publish(routeTopic.name, ROUTE_KEY, value)
              : Promise.resolve(unavailable('No bus worker')),
          busDown: () =>
            !controller ||
            controller.state === 'restarting' ||
            controller.state === 'crashed' ||
            controller.state === 'failed',
          stateDropped: (bytes) => emit('route:state_dropped', { bytes }),
          navigateError: (e) => emit('route:navigate_error', e),
          ...(config.dev ? { dev: { subscribed: () => routeWatched } } : {}),
        });
  if (router && controller) void router.sync();

  /** A render bridge for one isolate: links go through the router when routing is on. */
  function bridgeFor(id: string): ReturnType<typeof createIsoloopDomBridge> {
    if (!router) return createIsoloopDomBridge(registry);
    return createIsoloopDomBridge(registry, {
      rewriteHref: (href) => router.rewrite(href),
      onLink: (a, e) => {
        router.linkClick(a, e, id);
      },
    });
  }

  // Suspension (ADR 0001): idleness, visibility and the wake queue.
  const sleep: Sleep<Slot> = createSleep({
    slots,
    maxWakes: config.suspend?.maxConcurrentWakes ?? 4,
    topics: config.contracts?.list.topics ?? [],
    placeOf: (id) => compositor.host(id)?.getBoundingClientRect(),
    feed,
    start: (slot) => {
      start(slot, { wake: true });
    },
  });

  const tick = setInterval(() => {
    const at = performance.now();
    hostLag.tick(at);
    controller?.feed({ k: 'tick', at });
    for (const slot of slots.values()) {
      feed(slot, { k: 'tick', at, pool: slot.loaded?.pool });
      if (sleep.idle(slot, at)) feed(slot, { k: 'suspend' });
    }
    sleep.tick();
  }, TICK_MS);

  // Hidden and frozen tabs (ADR 0001): a hidden page's timers are throttled
  // and a frozen one runs nothing, so silence there says nothing about an
  // isolate. Judge nothing while hidden; restart every clock on the way back.
  const visibility = (): void => {
    const at = performance.now();
    controller?.feed(document.hidden ? { k: 'hidden' } : { k: 'visible', at });
    for (const slot of slots.values()) sleep.visibility(slot, at);
  };
  const resumed = (): void => {
    const at = performance.now();
    controller?.feed({ k: 'visible', at });
    for (const slot of slots.values()) feed(slot, { k: 'visible', at });
  };
  // Persistent topics are written at once when the page may be discarded or
  // go away (ADR 0001, what the browser still controls).
  const flush = (): void => controller?.flush();
  document.addEventListener('visibilitychange', visibility);
  document.addEventListener('resume', resumed);
  document.addEventListener('freeze', flush);
  window.addEventListener('pagehide', flush);

  const get = (id: string): Slot => {
    const slot = slots.get(id);
    if (!slot) throw new Error(`No isolate "${id}"`);
    return slot;
  };

  const { calls: busCalls, end: endResponders } = createBusCalls(
    controller,
    topicsByName,
    tools,
    slots,
  );
  // Set only for the length of a `claimPools` spawn, which may use reserved pools.
  let reservedOk = false;
  const kernel: Kernel = {
    spawn(manifest) {
      refuse(
        manifestProblem(manifest, {
          reservedOk,
          reservedIds: HOST_CONNECTION_PREFIX,
          kindOf: (src) => srcKind(src, sources),
        }),
      );
      if (contractsFailed)
        throw new KernelError(
          'bus_failed',
          `"${manifest.id}": the bus failed to load its contracts`,
        );
      if (slots.has(manifest.id)) throw new Error(`Isolate "${manifest.id}" already exists`);
      const slot: Slot = {
        manifest,
        sup: initialSupervision(performance.now()),
        loaded: null,
        timer: undefined,
        graceTimer: undefined,
        closed: Promise.resolve(),
        onClosed: () => {},
        fmt: undefined,
        idle: undefined,
        dropped: 0,
        warnedHold: false,
        warnedHead: false,
        canvases: new WeakSet(),
        observers: [],
        waiting: false,
        inspectEnd: undefined,
        token: undefined,
      };
      slots.set(manifest.id, slot);
      sleep.add(slot);
      if (document.hidden) feed(slot, { k: 'hidden' });
      if (manifest.surface) {
        compositor.attach(manifest.id, manifest.surface, bridgeFor(manifest.id), (event) => {
          post(slot, { v: 1, t: 'event', p: event });
        });
        sleep.observe(slot, compositor.host(manifest.id));
      }
      start(slot);
      const id = manifest.id;
      return {
        id,
        snapshot: () => snapshot(get(id)),
        stop: () => kernel.stop(id),
        restart: () => kernel.restart(id),
      };
    },

    stop(id) {
      const slot = get(id);
      clearTimeout(slot.timer);
      sleep.unobserve(compositor.host(id));
      if (slot.sup.state === 'suspended') controller?.forget(id);
      feed(slot, { k: 'stop' });
      // A failed isolate has no worker; nothing else to wait for.
      if (slot.sup.state !== 'stopped') terminate(slot);
      compositor.detach(id);
      slots.delete(id);
      return slot.loaded ? slot.closed : Promise.resolve();
    },

    restart(id) {
      feed(get(id), { k: 'respawn' });
      return Promise.resolve();
    },

    resume(id) {
      feed(get(id), { k: 'wake' });
      return Promise.resolve();
    },

    ...busCalls,

    debug: {
      crashBus: () => controller?.crash(),
      messages: () => ({ ...received }),
      workers: () => ({ live: loader.workers(), pools: loader.pools() }),
      onSurfaceWrite: (fn) => {
        surfaceWrites.add(fn);
        return () => {
          surfaceWrites.delete(fn);
        };
      },
    },

    on(event, fn) {
      const set = listeners[event];
      set.add(fn);
      return () => {
        set.delete(fn);
      };
    },

    isolates() {
      // Called through a function here: passed to `map` itself, it ran up to 4 times slower in V8.
      return [...slots.values()].map((slot) => snapshot(slot));
    },

    inspect() {
      return inspectFeed.open();
    },

    pools,

    syncRoute() {
      void router?.sync();
    },

    async destroy() {
      // Before the first await: a subscribe callback or respond handler that
      // calls destroy() gets none of the records after it in its delivery.
      controller?.interrupt();
      clearInterval(tick);
      inspectFeed.destroy();
      sleep.destroy();
      document.removeEventListener('visibilitychange', visibility);
      document.removeEventListener('resume', resumed);
      document.removeEventListener('freeze', flush);
      window.removeEventListener('pagehide', flush);
      await Promise.all([
        ...[...slots.keys()].map((id) => kernel.stop(id)),
        // Those an earlier `stop` or `destroy` is still shutting down have left `slots`.
        ...[...closing.values()].map((slot) => slot.closed),
      ]);
      router?.destroy();
      controller?.destroy();
      endResponders();
    },
  };
  reservedSpawns.set(kernel, (manifest) => {
    reservedOk = true;
    try {
      return kernel.spawn(manifest);
    } finally {
      reservedOk = false;
    }
  });
  return kernel;
}

/** Each kernel's spawn that may use reserved pools, handed out by `claimPools`, one claim at a time. */
const reservedSpawns = new WeakMap<Kernel, (manifest: IsolateManifest) => IsolateHandle>();
const claimed = new WeakSet<Kernel>();

/**
 * Claims a kernel's reserved pools (`balancer-…`) for `@isoloop/balancer`.
 * The returned `spawn` is `kernel.spawn` that may also name those
 * pools; a plain `kernel.spawn` with one throws `reserved_pool`. A kernel has
 * one claim at a time, so one balancer: a second claim throws
 * `balancer_exists` until the first is released. `release()` gives the claim
 * back (the balancer's `dispose`): its `spawn` then throws `reserved_pool`,
 * isolates already in reserved pools keep running, and the kernel can be
 * claimed again.
 *
 * @internal Used by `@isoloop/balancer`; not part of the public API.
 */
export function claimPools(
  kernel: Kernel,
  prefix: 'balancer',
): { spawn: (manifest: IsolateManifest) => IsolateHandle; release: () => void } {
  if (`${prefix}-` !== RESERVED_POOL_PREFIX)
    throw new KernelError('invalid_config', `claimPools: unknown prefix ${JSON.stringify(prefix)}`);
  const spawn = reservedSpawns.get(kernel);
  if (!spawn) throw new KernelError('invalid_config', 'claimPools: not a kernel from createKernel');
  if (claimed.has(kernel))
    throw new KernelError('balancer_exists', 'claimPools: this kernel already has a balancer');
  claimed.add(kernel);
  let released = false;
  return {
    spawn: (manifest) => {
      if (released) throw new KernelError('reserved_pool', 'claimPools: this claim was released');
      return spawn(manifest);
    },
    release: () => {
      if (released) return;
      released = true;
      claimed.delete(kernel);
    },
  };
}
