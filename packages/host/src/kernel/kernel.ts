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
} from '@isoloop/protocol';
import { agentsConfigProblem, buildTools, type AgentTool } from '../agents/agents';
import { createBusController } from '../bus/controller';
import { HOST_CONNECTION_PREFIX, unavailable, type BusController } from '../bus/controller-types';
import { createCompositor } from '../render/compositor';
import { createFeed } from './feed';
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
import {
  KernelError,
  type KernelConfig,
  type IsolateManifest,
  type KernelEvents,
  type KernelEvent,
  type IsolateHandle,
  type Kernel,
} from './kernel-types';
import type { LoadedWorker, LoadOptions } from './loader';
import { createMessages, type Messages } from './messages';
import { createIsoloopDomBridge } from '../render/isoloop-dom';
import { createRouter, type Router } from '../router/router';
import { createSleep, type Sleep } from './sleep';
import { createRegistry, type ComponentRegistry } from '../render/registry';
import { createHostLag } from '../supervisor/timers';
import { sourcesProblem, srcKind, type SourceScheme } from './sources';
import { initialSupervision, type IsolateSupervision } from '../supervisor/machine';
import { createWorkers, type Workers } from './workers';

/** `bus:quota` fires once storage use reaches this share of the quota. */
const QUOTA_WARN = 0.8;

/** An isolate. The kernel makes it, and writes none of its fields after that. */
type Slot = {
  readonly manifest: IsolateManifest;
  /** Where the supervisor has it. Only `feed.ts` writes it. */
  readonly sup: IsolateSupervision;
  /** The restart that waits out its backoff. Only `feed.ts` writes it. */
  readonly timer: ReturnType<typeof setTimeout> | undefined;
  /** Its worker, `null` when it has none. Only `workers.ts` writes it. */
  readonly loaded: LoadedWorker | null;
  /** Terminates a worker that outlives its shutdown grace. Only `workers.ts` writes it. */
  readonly graceTimer: ReturnType<typeof setTimeout> | undefined;
  /** Settled once the worker is gone. Only `workers.ts` writes it, and `onClosed`. */
  readonly closed: Promise<void>;
  readonly onClosed: () => void;
  /** Starts once the last worker with its id is gone. Only `workers.ts` writes it. */
  readonly waiting: boolean;
  /** Ends the `inspect` port of this worker. Only `workers.ts` writes it. */
  readonly inspectEnd: (() => void) | undefined;
  /** A pool member's instance token (ADR 0023, point 36). Only `workers.ts` writes it. */
  readonly token: string | undefined;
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
  /** For the bus worker and every isolate. */
  const intervals = {
    commitIntervalMs: config.bus?.commitIntervalMs ?? DEFAULT_COMMIT_INTERVAL_MS,
    heartbeatMs: config.heartbeat?.everyMs ?? 100,
  };
  const cfg = supervisorConfig(config);
  /** How late the supervision tick fired, summed: the kill and ready timers leave it out. */
  const hostLag = createHostLag(TICK_MS, performance.now());
  const slots = new Map<string, Slot>();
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

  const calls: HostCalls = createHostCalls(compositor, () => router);
  const workers: Workers<Slot> = createWorkers({
    config,
    slots,
    compositor,
    calls,
    intervals,
    budget,
    sourceFor,
    bridgeFor,
    controller: () => controller,
    messages: () => messages,
    sleep: () => sleep,
    inspect: () => inspectFeed.open(),
    feed: (slot, input) => feed(slot, input),
    emit,
  });
  const { closing, loader, start, terminate, count } = workers;
  const feed = createFeed<Slot>({
    slots,
    cfg,
    hostLag,
    compositor,
    workers,
    wake: (slot) => sleep.wake(slot),
    emit,
  });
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
          ...intervals,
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
          slot.loaded?.post({ v: 1, t: 'event', p: event });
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
      messages: () => ({ ...workers.received }),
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
