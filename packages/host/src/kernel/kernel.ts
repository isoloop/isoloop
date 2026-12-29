/*
 * The public façade (design §4.1): spawn, stop, restart, events and
 * snapshots. Wiring only; the decisions live in the supervisor, the DOM writes
 * in the compositor.
 */
import {
  commitIntervalProblem,
  DEFAULT_COMMIT_INTERVAL_MS,
  DEFAULT_DELIVERY_MAX,
  DEFAULT_DELIVERY_WINDOW_MS,
  deliveryProblem,
  BusError,
  isIsolateToHost,
  isSystemTopic,
  matchAny,
  ROUTE_KEY,
  routeTopic,
  type BusRecord,
  type CallResult,
  type IdleReport,
  type Retention,
  type OnView,
  type TypedRecord,
  type ErrorCode,
  type Grants,
  type HostMethod,
  type Rect,
  type HostToIsolate,
  type InspectControl,
  type InspectIsolate,
  MAX_BLOCK_MS,
} from '@isoloop/protocol';
import {
  agentsConfigProblem,
  buildTools,
  requestOptionsProblem,
  type AgentTool,
} from '../agents/agents';
import { createBusController, HOST_CONNECTION_PREFIX, type BusController } from '../bus/controller';
import { createCompositor } from '../render/compositor';
import { missingFeatures } from './features';
import { createInspectFeed, serveInspectPort } from '../inspect/inspect';
import {
  KernelError,
  type KernelConfig,
  type IsolateManifest,
  type IsolateSnapshot,
  type PoolSnapshot,
  type KernelEvents,
  type KernelEvent,
  type IsolateHandle,
  type Kernel,
} from './kernel-types';
import { createLoader, ENTRY_MARK, type LoadedWorker, type LoadOptions } from './loader';
import { memoryMeasure, type MemoryWorker } from '../inspect/memory';
import { createIsoloopDomBridge, ISOLOOP_DOM_FMT } from '../render/isoloop-dom';
import { createRouter, type Router } from '../router/router';
import { checkRequires } from './version';
import { createRegistry, type ComponentRegistry } from '../render/registry';
import { createHostLag, DEFAULT_BACKOFF } from '../supervisor/timers';
import { sourceDetail, sourcesProblem, srcKind, type SourceScheme } from './sources';
import {
  DEFAULT_SUPERVISOR_CONFIG,
  initialSupervision,
  step,
  type IsolateSupervision,
  type SupervisorConfig,
  type SupervisorEffect,
  type SupervisorInput,
} from '../supervisor/machine';

/** ADR 0015, decision 6, in the words the guide and devtools use. */
const SHARED_DOCUMENT_WARNING = "Members of this pool can read each other's DOM and input.";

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
  dropped: number;
  /** The render format the isolate reported in `ready`; patches in any other are dropped. */
  fmt: string | undefined;
  /** From the last beat: what suspension needs to know. */
  idle: IdleReport | undefined;
  /** The surface is on screen (IntersectionObserver), ignoring the tab's visibility. */
  intersecting: boolean;
  /** `performance.now()` when the surface last stopped being visible. */
  hiddenSince: number;
  /** Started by the wake queue and not yet out of `loading`. */
  waking: boolean;
  /** Waits in the wake queue, or is about to be started from it. */
  queuedWake: boolean;
  /** Starts once the last worker with its id is gone (`startAfter`). */
  waiting: boolean;
  warnedHold: boolean;
  /** `dev`: already warned that this isolate renders into `document.head`. */
  warnedHead: boolean;
  /** Canvases handed over with `requestCanvas`; each goes once. */
  canvases: WeakSet<HTMLCanvasElement>;
  /** Resize observers on those canvases, disconnected when the worker goes. */
  observers: ResizeObserver[];
  /** Ends the `inspect` port of this worker (ADR 0020, decision 6), for an isolate holding `inspect`. */
  inspectEnd: (() => void) | undefined;
  warnedTopics: Set<string>;
  /**
   * A pool member's instance token (ADR 0023, point 36): new at each start,
   * kept across a bus restart's reattach, since that's the same instance.
   */
  token: string | undefined;
};

/** `afterMs` for a suspendable manifest, or `undefined` for `'never'`. */
function suspendAfter(m: IsolateManifest): number | undefined {
  const s = m.suspend;
  if (s === undefined || s === 'never') return undefined;
  if (s === 'when-idle') return 60_000;
  return s.whenIdle.afterMs;
}

/** On-screen order: top to bottom, then left to right; headless last. */
export function wakeOrder(
  items: readonly { id: string; rect: { top: number; left: number } | undefined }[],
): string[] {
  const ranked = items.map((x, i) => ({ ...x, i }));
  ranked.sort((a, b) => {
    if (!a.rect || !b.rect) return a.rect ? -1 : b.rect ? 1 : a.i - b.i;
    return a.rect.top - b.rect.top || a.rect.left - b.rect.left || a.i - b.i;
  });
  return ranked.map((x) => x.id);
}

/** Render formats a host accepts in `ready` for an isolate with a surface (ADR 0011: exact match). */
const SURFACE_FMTS: readonly string[] = [ISOLOOP_DOM_FMT];

const DEFAULT_GRANTS: Grants = { publish: [], subscribe: [] };
/** `kernel.request`'s default timeout: the bus's (system design §6.3). */
const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;

/** Stylesheet texts from a patch; anything else is ignored. Capped so one patch can't flood the root. */
function stylesOf(x: unknown): string[] | undefined {
  if (!Array.isArray(x)) return undefined;
  const texts = x.filter((t): t is string => typeof t === 'string').slice(0, 64);
  return texts.length > 0 ? texts : undefined;
}

/** Head tags from a patch: short tag names only, at most 8. */
function headOf(x: unknown): string[] | undefined {
  if (!Array.isArray(x)) return undefined;
  const tags = x
    .filter((t): t is string => typeof t === 'string' && /^[a-z][a-z0-9-]{0,31}$/.test(t))
    .slice(0, 8);
  return tags.length > 0 ? tags : undefined;
}

/** A canvas side from `requestCanvas`'s size: a positive integer up to 16,384, or nothing. */
function canvasSide(size: unknown, k: 'width' | 'height'): number | undefined {
  const v: unknown = typeof size === 'object' && size !== null ? Reflect.get(size, k) : undefined;
  return typeof v === 'number' && Number.isInteger(v) && v > 0 && v <= 16_384 ? v : undefined;
}

/** `scrollIntoView` options from an isolate, keeping only what the DOM accepts. */
function scrollOptions(x: unknown): ScrollIntoViewOptions {
  const out: ScrollIntoViewOptions = {};
  if (typeof x !== 'object' || x === null) return out;
  const pick = <T extends string>(k: string, ok: readonly T[]): T | undefined => {
    const v: unknown = Reflect.get(x, k);
    return ok.find((o) => o === v);
  };
  const positions = ['start', 'center', 'end', 'nearest'] as const;
  const behavior = pick('behavior', ['auto', 'instant', 'smooth'] as const);
  const block = pick('block', positions);
  const inline = pick('inline', positions);
  if (behavior) out.behavior = behavior;
  if (block) out.block = block;
  if (inline) out.inline = inline;
  return out;
}

/** Pool names `@isoloop/balancer` owns (ADR 0017); only a `claimPools` spawn may use them. */
const RESERVED_POOL_PREFIX = 'balancer-';

function validate(
  m: IsolateManifest,
  reservedOk: boolean,
  sources: Readonly<Record<string, SourceScheme>>,
): void {
  if (typeof m.id !== 'string' || m.id === '' || typeof m.src !== 'string' || m.src === '')
    throw new KernelError('invalid_manifest', 'A manifest needs a non-empty `id` and `src`');
  const kind = srcKind(m.src, sources);
  if (kind.kind === 'unknown')
    throw new KernelError(
      'invalid_manifest',
      `"${m.id}": \`src\` names the scheme "${kind.scheme}", which isn't in KernelConfig.sources and isn't a URL scheme`,
    );
  if (m.id.startsWith(HOST_CONNECTION_PREFIX))
    throw new KernelError(
      'invalid_manifest',
      `"${m.id}": ids starting with ${HOST_CONNECTION_PREFIX} belong to the kernel`,
    );
  if (m.pool !== undefined) {
    if (typeof m.pool !== 'string' || m.pool === '')
      throw new KernelError('invalid_manifest', `"${m.id}": \`pool\` must be a non-empty string`);
    if (!reservedOk && m.pool.startsWith(RESERVED_POOL_PREFIX))
      throw new KernelError(
        'reserved_pool',
        `"${m.id}": pool names starting ${RESERVED_POOL_PREFIX} belong to @isoloop/balancer`,
      );
  }
  if (m.pool !== undefined && m.grants?.inspect === true)
    throw new KernelError(
      'invalid_config',
      `"${m.id}": an isolate holding \`inspect\` can't be pooled: a pool merges its members' grants (ADR 0020, decision 6)`,
    );
  const s = m.suspend;
  if (s !== undefined && s !== 'never' && s !== 'when-idle') {
    const ms: unknown = typeof s === 'object' && s !== null ? s.whenIdle?.afterMs : undefined;
    if (typeof ms !== 'number' || !(ms > 0))
      throw new KernelError('invalid_manifest', `"${m.id}": unknown \`suspend\` value`);
  }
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
  if ((config.contracts === undefined) !== (config.workers.bus === undefined))
    throw new KernelError(
      'invalid_config',
      '`contracts` and `workers.bus` go together: the bus worker needs both',
    );
  if (config.bus?.commitIntervalMs !== undefined) {
    const problem = commitIntervalProblem(config.bus.commitIntervalMs);
    if (problem) throw new KernelError('invalid_config', problem);
  }
  if (config.bus?.delivery !== undefined) {
    const problem = deliveryProblem(config.bus.delivery);
    if (problem) throw new KernelError('invalid_config', problem);
  }
  if (config.sources !== undefined) {
    const problem = sourcesProblem(config.sources);
    if (problem) throw new KernelError('invalid_config', problem);
  }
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
  const healthyAfterMs = config.supervisor?.healthyAfterMs;
  if (
    healthyAfterMs !== undefined &&
    !(typeof healthyAfterMs === 'number' && Number.isInteger(healthyAfterMs) && healthyAfterMs > 0)
  )
    throw new KernelError(
      'invalid_config',
      `supervisor.healthyAfterMs must be a positive integer, got ${String(healthyAfterMs)}`,
    );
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
  const def = DEFAULT_SUPERVISOR_CONFIG;
  const cfg: SupervisorConfig = {
    ...def,
    strategy: config.supervisor?.strategy ?? def.strategy,
    maxRestarts: config.supervisor?.maxRestarts ?? def.maxRestarts,
    withinMs: config.supervisor?.withinMs ?? def.withinMs,
    healthyAfterMs: healthyAfterMs ?? def.healthyAfterMs,
    backoff: { ...DEFAULT_BACKOFF, ...config.supervisor?.backoff },
    blockedAfterMs: config.heartbeat?.blockedAfterMs ?? def.blockedAfterMs,
    killAfterMs: config.heartbeat?.killAfterMs ?? def.killAfterMs,
    readyTimeoutMs: config.heartbeat?.readyTimeoutMs ?? def.readyTimeoutMs,
  };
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

  // Chromium on a cross-origin isolated page; otherwise no memory figures (ADR 0020, decision 4).
  const measureMemory = memoryMeasure();
  // Read lazily: the getters it calls are defined below.
  const inspectFeed = createInspectFeed({
    isolates: (): InspectIsolate[] =>
      [...slots.values()].map((slot) => {
        const kind = srcKind(slot.manifest.src, sources);
        const isolate: InspectIsolate = snapshot(slot);
        if (kind.kind === 'scheme')
          isolate.source = {
            scheme: kind.scheme,
            detail: sourceDetail(sources[kind.scheme], kind.rest),
          };
        return isolate;
      }),
    pools: () => kernel.pools(),
    busState: () => controller?.state ?? 'none',
    delivery: () => {
      const d = config.bus?.delivery;
      return d === undefined
        ? undefined
        : {
            windowMs: d.windowMs ?? DEFAULT_DELIVERY_WINDOW_MS,
            max: d.max ?? DEFAULT_DELIVERY_MAX,
          };
    },
    tap: (spec, fn) => {
      if (!controller) {
        throw new BusError({
          code: 'bus_unavailable',
          message: 'No bus worker: KernelConfig.contracts is not set',
        });
      }
      return controller.tap(spec, fn);
    },
    read: (topic, last) =>
      controller
        ? controller.read(topic, last)
        : Promise.resolve({
            ok: false,
            error: {
              code: 'bus_unavailable',
              message: 'No bus worker: KernelConfig.contracts is not set',
            },
          }),
    control: (action, id, ms) => inspectControl(action, id, ms),
    workers: (): MemoryWorker[] => {
      // One entry per live worker; a URL that several live workers share
      // (a bootstrap URL without the tiny entry's mark) can't be told apart,
      // so those workers get no figure.
      const byWorker = new Map<Worker, MemoryWorker & { ids: string[] }>();
      for (const [id, slot] of slots) {
        const l = slot.loaded;
        if (!l) continue;
        const w = byWorker.get(l.worker) ?? { url: l.url, ids: [], pool: l.pool !== undefined };
        w.ids.push(id);
        byWorker.set(l.worker, w);
      }
      const all = [...byWorker.values()];
      const count = new Map<string, number>();
      for (const w of all) count.set(w.url, (count.get(w.url) ?? 0) + 1);
      return all.filter((w) => count.get(w.url) === 1);
    },
    ...(measureMemory ? { measure: measureMemory } : {}),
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

  /** Topics the host answers with `kernel.respond`, from the call until `off()` (ADR 0030). */
  const hostResponders = new Set<string>();

  /**
   * The host or an isolate could answer a request on `topic` (ADR 0018,
   * decision 6; ADR 0030, decision 5): the host responds to it, or an
   * isolate's grants let it subscribe and it isn't stopped or failed.
   * Stopped isolates leave `slots`, so only `failed` is left to rule out.
   */
  const hasResponder = (topic: string): boolean => {
    if (hostResponders.has(topic)) return true;
    for (const slot of slots.values()) {
      if (slot.sup.state === 'failed' || slot.sup.state === 'stopped') continue;
      if (matchAny((slot.manifest.grants ?? DEFAULT_GRANTS).subscribe, topic)) return true;
    }
    return false;
  };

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
    for (const o of slot.observers.splice(0)) o.disconnect();
    slot.inspectEnd?.();
    slot.inspectEnd = undefined;
    if (!slot.loaded) return;
    slot.loaded.terminate();
    slot.loaded = null;
    // A suspended headless isolate is woken by records on its topics (ADR 0001).
    // Visual or headless, a suspended isolate's watched topics keep their
    // snapshot maps for its wake (ADR 0023, point 45).
    controller?.detach(slot.manifest.id, {
      wake: slot.sup.state === 'suspended' && !slot.manifest.surface,
      suspended: slot.sup.state === 'suspended',
    });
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
  /** Set once the marked bootstrap URL turned out not to be the tiny entry. */
  let entryWarned = false;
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
          // Any member's wake condition wakes the whole pool (M2c, ADR 0001).
          for (const s of slot.manifest.pool === undefined
            ? [slot]
            : [...slots.values()].filter(
                (o) =>
                  o.manifest.pool === slot.manifest.pool &&
                  (o === slot || o.sup.state === 'suspended'),
              ))
            if (!s.queuedWake) {
              s.queuedWake = true;
              wakeQueue.push(s);
            }
          pumpWakes();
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

  /**
   * Host calls (design §4.7). DOM calls run after every patch the isolate
   * sent before them, in the compositor's frame, so `measure` sees the
   * layout those patches produce.
   */
  const hostCall = (slot: Slot, re: string, method: HostMethod, args: unknown[]): void => {
    const reply = (p: CallResult): void => {
      if (slot.loaded) post(slot, { v: 1, t: 'result', re, p });
    };
    const fail = (code: ErrorCode, message: string): void => {
      reply({ ok: false, error: { code, message } });
    };
    switch (method) {
      case 'measure':
      case 'focus':
      case 'scrollIntoView': {
        if (!slot.manifest.surface) {
          fail('no_surface', `${method}: a headless isolate has no surface (ADR 0008)`);
          return;
        }
        const [nodeId, opts] = args;
        compositor.after(slot.manifest.id, ({ host, bridge }) => {
          const el = typeof nodeId === 'string' ? bridge.nodeFor?.(nodeId) : undefined;
          if (!el) {
            fail('not_found', `${method}: no rendered node ${JSON.stringify(nodeId)}`);
            return;
          }
          if (method === 'measure') {
            const r = el.getBoundingClientRect();
            const base = host.getBoundingClientRect();
            const rect: Rect = {
              x: r.x - base.x,
              y: r.y - base.y,
              width: r.width,
              height: r.height,
            };
            reply({ ok: true, value: rect });
            return;
          }
          if (method === 'focus') {
            if (el instanceof HTMLElement || el instanceof SVGElement) el.focus();
          } else {
            el.scrollIntoView(scrollOptions(opts));
          }
          reply({ ok: true, value: null });
        });
        return;
      }
      case 'navigate': {
        // Checked in the runtime too; the kernel is the one that counts (ADR 0002).
        if (slot.manifest.grants?.navigate !== true) {
          fail('forbidden', 'navigate: this isolate has no navigate grant (ADR 0002)');
          return;
        }
        if (!router) {
          fail('routing_disabled', 'navigate: routing is off (KernelConfig.routing)');
          return;
        }
        const [href, opts] = args;
        if (typeof href !== 'string') {
          fail('invalid', 'navigate: href must be a string');
          return;
        }
        const o = typeof opts === 'object' && opts !== null ? opts : {};
        const replace: unknown = Reflect.get(o, 'replace');
        const state: unknown = Reflect.get(o, 'state');
        void router
          .navigate(href, {
            replace: replace === true,
            from: slot.manifest.id,
            ...(state === undefined ? {} : { state }),
          })
          .then((r) => {
            if (r.ok) reply({ ok: true, value: r.value });
            else fail(r.code, r.message);
          });
        return;
      }
      case 'requestCanvas': {
        if (!slot.manifest.surface) {
          fail('no_surface', 'requestCanvas: a headless isolate has no surface (ADR 0008)');
          return;
        }
        const [nodeId, size] = args;
        if (typeof nodeId !== 'string') {
          fail('not_found', 'requestCanvas: not a rendered node');
          return;
        }
        compositor.after(slot.manifest.id, ({ bridge }) => {
          const el = bridge.nodeFor?.(nodeId);
          if (!(el instanceof HTMLCanvasElement)) {
            fail('not_found', `requestCanvas: no rendered <canvas> ${JSON.stringify(nodeId)}`);
            return;
          }
          if (slot.canvases.has(el)) {
            fail('invalid', 'requestCanvas: this canvas was already handed over');
            return;
          }
          const w = canvasSide(size, 'width');
          const h = canvasSide(size, 'height');
          if (w !== undefined) el.width = w;
          if (h !== undefined) el.height = h;
          const off = el.transferControlToOffscreen();
          slot.canvases.add(el);
          // Its CSS size, as `resize` events (the first one comes at once).
          const watch = new ResizeObserver(([entry]) => {
            if (!entry || !slot.loaded) return;
            const { width, height } = entry.contentRect;
            post(slot, {
              v: 1,
              t: 'event',
              p: {
                type: 'resize',
                target: nodeId,
                currentTargets: [nodeId],
                mods: { alt: false, ctrl: false, meta: false, shift: false },
                width,
                height,
              },
            });
          });
          watch.observe(el);
          slot.observers.push(watch);
          if (slot.loaded)
            post(slot, { v: 1, t: 'result', re, p: { ok: true, value: off } }, [off]);
        });
        return;
      }
      default:
        fail('unsupported', `Unknown host method ${JSON.stringify(method)}`);
    }
  };

  const onMessage = (slot: Slot, msg: unknown): void => {
    const id = slot.manifest.id;
    // A stopped isolate whose id was spawned again only finishes shutting
    // down: what else it sends would reach the new isolate's surface.
    const current = slots.get(id);
    if (current !== undefined && current !== slot) {
      if (isIsolateToHost(msg) && msg.t === 'bye') terminate(slot);
      return;
    }
    if (isIsolateToHost(msg)) {
      switch (msg.t) {
        case 'ready': {
          const fmt = msg.p.renderFmt;
          const surface = Boolean(slot.manifest.surface);
          if (surface ? !SURFACE_FMTS.includes(fmt) : fmt !== 'none') {
            const speaks = surface ? SURFACE_FMTS.join(' or ') : "'none' (headless)";
            feed(slot, {
              k: 'renderFmtMismatch',
              at: performance.now(),
              message: `The isolate renders ${JSON.stringify(fmt)}; this host speaks ${speaks}`,
            });
            return;
          }
          const verdict = checkRequires(msg.p.requires);
          if (!verdict.ok) {
            feed(slot, {
              k: 'versionMismatch',
              at: performance.now(),
              reason: verdict.reason,
              message: `"${id}" was ${verdict.message} (ADR 0012)`,
            });
            return;
          }
          slot.fmt = fmt;
          const boot = config.workers.isolateBootstrap;
          if (msg.p.entry !== true && boot.endsWith(ENTRY_MARK) && !entryWarned) {
            // Marked as the tiny entry, but it isn't: stop giving workers fragments.
            entryWarned = true;
            loader.entryDenied(boot);
            console.warn(
              `Isoloop: workers.isolateBootstrap ends in ${ENTRY_MARK} but doesn't start @isoloop/runtime/worker; memory per isolate is off (ADR 0020)`,
            );
          }
          feed(slot, { k: 'ready', at: performance.now() });
          return;
        }
        case 'beat':
          slot.idle = slot.loaded?.pool === undefined ? msg.p.idle : msg.p.members?.[id];
          if (
            config.dev &&
            !slot.warnedHold &&
            msg.p.idle?.holds.some((h) => h.ageMs > 10 * 60_000)
          ) {
            slot.warnedHold = true;
            console.warn(
              `[isoloop] "${id}" has held keepAwake() for over 10 minutes; it can't be suspended (ADR 0001).`,
            );
          }
          {
            const at = performance.now();
            feed(slot, { k: 'beat', at, lagMs: msg.p.lagMs });
            if (listeners['isolate:beat'].size > 0 || inspectFeed.live) {
              const pool = slot.manifest.pool;
              const busyMs = slot.idle?.busyMs;
              const beat = {
                id,
                ...(pool === undefined ? {} : { pool }),
                lagMs: msg.p.lagMs,
                ...(busyMs === undefined ? {} : { busyMs }),
                at,
              };
              emit('isolate:beat', beat);
              if (inspectFeed.live) inspectFeed.beat(beat);
            }
          }
          return;
        case 'patch':
          if (slot.fmt !== undefined && slot.fmt !== 'none' && msg.p.fmt === slot.fmt)
            compositor.enqueue(id, msg.p.batch, stylesOf(msg.p.styles));
          else slot.dropped++;
          if (config.dev && !slot.warnedHead) {
            const tags = headOf(msg.p.head);
            if (tags) {
              slot.warnedHead = true;
              console.warn(
                `[isoloop] "${id}" put ${tags.map((t) => `<${t}>`).join(', ')} into document.head; Isoloop doesn't render an isolate's head, so it stays in the worker (M3a).`,
              );
            }
          }
          return;
        case 'error':
          feed(slot, {
            k: 'error',
            at: performance.now(),
            fatal: msg.p.fatal,
            message: msg.p.message,
          });
          return;
        case 'call':
          if (msg.id === undefined) slot.dropped++;
          else hostCall(slot, msg.id, msg.p.method, msg.p.args);
          return;
        case 'bye':
          // Only a worker asked to shut down, whatever its isolate does by now.
          if (closing.get(id) === slot) terminate(slot);
          return;
      }
    }
    slot.dropped++;
  };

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
    slot.queuedWake = false;
    const queued = wakeQueue.indexOf(slot);
    if (queued >= 0) wakeQueue.splice(queued, 1);
    // The last worker with this id, stopped or suspended, hasn't said `bye`:
    // start after it, so that its end can't be this one's, nor end this one's
    // bus connection or pool member. Waits at most the stop grace (`stopGraceMs`).
    const prev = closing.get(manifest.id);
    if (prev) {
      startAfter(slot, prev);
      return;
    }
    slot.waiting = false;
    slot.fmt = undefined;
    slot.idle = undefined;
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
        if (other !== slot && isIdle(other, at)) feed(other, { k: 'suspend' });
      const message = err instanceof Error ? err.message : String(err);
      feed(slot, { k: 'spawnFailed', at: performance.now(), message });
      return;
    }
    loaded.worker.addEventListener('message', (e: MessageEvent<unknown>) => {
      if (!counted.has(e)) {
        counted.add(e);
        count(e.data);
      }
      if (slot.loaded === loaded && loaded.mine(e.data)) onMessage(slot, e.data);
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
              warnLossyTopics(m.subscriptions);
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
              : Promise.resolve({
                  ok: false,
                  error: { code: 'bus_unavailable', message: 'No bus worker' },
                }),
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
  const maxWakes = config.suspend?.maxConcurrentWakes ?? 4;
  const wakeQueue: Slot[] = [];
  const retentionOf = new Map<string, Retention>(
    (config.contracts?.list.topics ?? []).map((t) => [t.name, t.retention]),
  );

  const visible = (slot: Slot): boolean =>
    Boolean(slot.manifest.surface) && slot.intersecting && !document.hidden;

  /**
   * Suspendable now (ADR 0001). A pool member only when its whole pool is:
   * every other member not stopped or failed is idle or already suspended,
   * so the pool suspends as a whole (M2c).
   */
  function isIdle(slot: Slot, at: number): boolean {
    if (!memberIdle(slot, at)) return false;
    const pool = slot.manifest.pool;
    if (pool === undefined) return true;
    for (const other of slots.values()) {
      if (other === slot || other.manifest.pool !== pool) continue;
      const st = other.sup.state;
      if (st === 'stopped' || st === 'failed' || st === 'suspended') continue;
      if (!memberIdle(other, at)) return false;
    }
    return true;
  }

  function memberIdle(slot: Slot, at: number): boolean {
    const afterMs = suspendAfter(slot.manifest);
    const idle = slot.idle;
    if (afterMs === undefined || slot.sup.state !== 'running' || !idle) return false;
    if (idle.holds.length > 0 || idle.inFlight > 0 || idle.sinceDeliveryMs < afterMs) return false;
    if (slot.manifest.surface && (visible(slot) || at - slot.hiddenSince < afterMs)) return false;
    return true;
  }

  /** Pools already warned that a member's `suspend` has no effect. */
  const warnedPools = new Set<string>();
  /**
   * Registration warning (M2c): a pool suspends only as a whole, so a member
   * that asks for `suspend` in a pool with a member that never suspends
   * never will. Warns once per pool.
   */
  function warnPoolSuspend(pool: string): void {
    if (warnedPools.has(pool)) return;
    const members = [...slots.values()].filter((s) => s.manifest.pool === pool);
    const asks = members.filter((s) => suspendAfter(s.manifest) !== undefined);
    const never = members.filter((s) => suspendAfter(s.manifest) === undefined);
    if (asks.length === 0 || never.length === 0) return;
    warnedPools.add(pool);
    console.warn(
      `[isoloop] pool "${pool}" suspends only as a whole, and ${never.map((s) => `"${s.manifest.id}"`).join(', ')} never suspends, so \`suspend\` on ${asks.map((s) => `"${s.manifest.id}"`).join(', ')} has no effect (ADR 0001).`,
    );
  }

  /** Starts queued wakes, visible surfaces first in on-screen order, at most `maxWakes` at once. */
  function pumpWakes(): void {
    let running = 0;
    for (const slot of slots.values()) {
      if (slot.waking && slot.sup.state !== 'loading') slot.waking = false;
      if (slot.waking) running++;
    }
    if (running >= maxWakes || wakeQueue.length === 0) return;
    const pending = wakeQueue.filter(
      (s) => s.sup.state === 'suspended' && slots.get(s.manifest.id) === s,
    );
    const order = wakeOrder(
      pending.map((s) => {
        const host = s.manifest.surface ? compositor.host(s.manifest.id) : undefined;
        const r = host && visible(s) ? host.getBoundingClientRect() : undefined;
        return { id: s.manifest.id, rect: r ? { top: r.top, left: r.left } : undefined };
      }),
    );
    wakeQueue.length = 0;
    for (const id of order) {
      const slot = slots.get(id);
      if (!slot) continue;
      if (running >= maxWakes) {
        wakeQueue.push(slot);
        continue;
      }
      slot.waking = true;
      running++;
      start(slot, { wake: true });
    }
  }

  /** Registration warning: a suspendable isolate reading a topic that can drop records while it sleeps. */
  function warnLossyTopics(subs: readonly { consumer: string; topic: string }[]): void {
    for (const { consumer, topic } of subs) {
      const slot = slots.get(consumer);
      if (!slot || suspendAfter(slot.manifest) === undefined || slot.warnedTopics.has(topic))
        continue;
      const r = retentionOf.get(topic);
      if (r?.kind !== 'last-n' && r?.kind !== 'time') continue;
      slot.warnedTopics.add(topic);
      console.warn(
        `[isoloop] "${consumer}" can be suspended and reads ${topic} (${r.kind} retention): records it misses while suspended may be dropped, which arrives as a gap (ADR 0001).`,
      );
    }
  }

  const observer =
    typeof IntersectionObserver === 'undefined'
      ? undefined
      : new IntersectionObserver((entries) => {
          const at = performance.now();
          for (const e of entries) {
            const id = e.target instanceof HTMLElement ? e.target.dataset['isolateId'] : undefined;
            const slot = id === undefined ? undefined : slots.get(id);
            if (!slot) continue;
            const was = visible(slot);
            slot.intersecting = e.isIntersecting;
            if (was && !visible(slot)) slot.hiddenSince = at;
            if (visible(slot)) feed(slot, { k: 'wake' });
          }
        });

  const tick = setInterval(() => {
    const at = performance.now();
    hostLag.tick(at);
    controller?.feed({ k: 'tick', at });
    for (const slot of slots.values()) {
      feed(slot, { k: 'tick', at, pool: slot.loaded?.pool });
      if (isIdle(slot, at)) feed(slot, { k: 'suspend' });
    }
    if (wakeQueue.length > 0) pumpWakes();
  }, TICK_MS);

  // Hidden and frozen tabs (ADR 0001): a hidden page's timers are throttled
  // and a frozen one runs nothing, so silence there says nothing about an
  // isolate. Judge nothing while hidden; restart every clock on the way back.
  const visibility = (): void => {
    const at = performance.now();
    controller?.feed(document.hidden ? { k: 'hidden' } : { k: 'visible', at });
    for (const slot of slots.values()) {
      if (document.hidden && slot.intersecting) slot.hiddenSince = at;
      feed(slot, document.hidden ? { k: 'hidden' } : { k: 'visible', at });
      if (visible(slot)) feed(slot, { k: 'wake' });
    }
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

  /** The inspection feed's controls (ADR 0020, decision 6). */
  const inspectControl = (action: InspectControl, id: string, ms?: number): void => {
    const slot = get(id);
    switch (action) {
      case 'restart':
        void kernel.restart(id);
        return;
      case 'kill':
        // As if its worker had died: the supervisor restarts it, and a pool's
        // other members restart with it (M2c).
        if (slot.loaded)
          feed(slot, {
            k: 'workerError',
            at: performance.now(),
            message: 'killed through the inspection feed',
          });
        return;
      case 'block':
        post(slot, { v: 1, t: 'block', p: { ms: Math.min(Math.max(0, ms ?? 0), MAX_BLOCK_MS) } });
        return;
    }
  };

  const snapshot = (slot: Slot): IsolateSnapshot => {
    const { state, lastBeatAt, lagMs, restarts, reason, error } = slot.sup;
    const surface = compositor.stats(slot.manifest.id);
    return {
      id: slot.manifest.id,
      state,
      ...(slot.manifest.pool === undefined ? {} : { pool: slot.manifest.pool }),
      lastBeatAt,
      lagMs,
      restarts,
      dropped: slot.dropped,
      ...(reason === undefined ? {} : { reason }),
      ...(error === undefined ? {} : { error }),
      ...(surface === undefined ? {} : { surface }),
      ...(slot.idle && slot.idle.holds.length > 0 ? { holds: slot.idle.holds } : {}),
      ...(slot.idle?.busyMs === undefined ? {} : { busyMs: slot.idle.busyMs }),
    };
  };

  // Set only for the length of a `claimPools` spawn, which may use reserved pools.
  let reservedOk = false;
  const kernel: Kernel = {
    spawn(manifest) {
      validate(manifest, reservedOk, sources);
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
        dropped: 0,
        fmt: undefined,
        idle: undefined,
        intersecting: true,
        hiddenSince: performance.now(),
        waking: false,
        queuedWake: false,
        waiting: false,
        warnedHold: false,
        warnedHead: false,
        canvases: new WeakSet(),
        observers: [],
        inspectEnd: undefined,
        warnedTopics: new Set(),
        token: undefined,
      };
      slots.set(manifest.id, slot);
      if (manifest.pool !== undefined) warnPoolSuspend(manifest.pool);
      if (document.hidden) feed(slot, { k: 'hidden' });
      if (manifest.surface) {
        compositor.attach(manifest.id, manifest.surface, bridgeFor(manifest.id), (event) => {
          post(slot, { v: 1, t: 'event', p: event });
        });
        const host = compositor.host(manifest.id);
        if (host && suspendAfter(manifest) !== undefined) observer?.observe(host);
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
      const host = compositor.host(id);
      if (host) observer?.unobserve(host);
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

    async publish(topic, value, opts = {}) {
      if (isSystemTopic(topic.name))
        throw new BusError({ code: 'forbidden', message: `${topic.name} belongs to the kernel` });
      if (!controller)
        throw new BusError({
          code: 'bus_unavailable',
          message: 'No bus worker: KernelConfig.contracts is not set',
        });
      const r = await controller.publish(topic.name, opts.key, value);
      if (!r.ok) throw new BusError(r.error);
    },

    async request(topic, value, opts = {}) {
      const name = topic.name;
      const problem = requestOptionsProblem(opts);
      if (problem) throw new BusError({ code: 'invalid', message: problem });
      if (isSystemTopic(name))
        throw new BusError({ code: 'forbidden', message: `${name} belongs to the kernel` });
      if (!controller)
        throw new BusError({
          code: 'bus_unavailable',
          message: 'No bus worker: KernelConfig.contracts is not set',
        });
      const shape = topicsByName.get(name);
      if (!shape) throw new BusError({ code: 'unknown_topic', message: `unknown topic ${name}` });
      if (shape.reply === undefined)
        throw new BusError({ code: 'not_requestable', message: `${name} has no reply schema` });
      const { signal } = opts;
      const aborted = (): BusError =>
        new BusError({ code: 'aborted', message: `The request on ${name} was aborted` });
      if (signal?.aborted) throw aborted();
      if (!hasResponder(name))
        throw new BusError({
          code: 'no_responder',
          message: `Nothing can answer ${name}: no host responder, and no isolate with a subscribe grant for it is running or restarting`,
        });
      const timeoutMs = opts.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
      const call = controller.request(name, opts.key, value, {
        timeoutMs,
        ...(opts.via === undefined ? {} : { via: opts.via }),
      });
      let timer: ReturnType<typeof setTimeout> | undefined;
      let onAbort: (() => void) | undefined;
      const stop = new Promise<CallResult>((resolve) => {
        timer = setTimeout(() => {
          resolve({
            ok: false,
            error: { code: 'timeout', message: `No reply on ${name} within ${timeoutMs} ms` },
          });
        }, timeoutMs);
        onAbort = () =>
          resolve({ ok: false, error: { code: 'aborted', message: aborted().message } });
        signal?.addEventListener('abort', onAbort, { once: true });
      });
      const r = await Promise.race([call.result, stop]);
      clearTimeout(timer);
      if (onAbort) signal?.removeEventListener('abort', onAbort);
      if (!r.ok) {
        call.cancel();
        throw new BusError(r.error);
      }
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the broker validated the reply against the topic's reply schema
      return r.value as never;
    },

    tools: () => tools,

    respond(topic, handler) {
      const name = topic.name;
      if (isSystemTopic(name))
        throw new BusError({ code: 'forbidden', message: `${name} belongs to the kernel` });
      if (!controller)
        throw new BusError({
          code: 'bus_unavailable',
          message: 'No bus worker: KernelConfig.contracts is not set',
        });
      const shape = topicsByName.get(name);
      if (!shape) throw new BusError({ code: 'unknown_topic', message: `unknown topic ${name}` });
      if (shape.reply === undefined)
        throw new BusError({ code: 'not_requestable', message: `${name} has no reply schema` });
      if (hostResponders.has(name))
        throw new BusError({ code: 'invalid', message: `${name} already has a host responder` });
      if (tools.some((t) => t.name === name))
        throw new BusError({
          code: 'invalid',
          message: `${name} is exposed to agents; answer it from an isolate`,
        });
      hostResponders.add(name);
      const stop = controller.respond(name, (r, signal) => {
        const req = r.req;
        if (!req) return undefined;
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the broker validated the value against the topic's schema
        const value = r.value as never;
        return handler(value, { id: req.id, from: req.from, via: req.via, key: r.key, signal });
      });
      let on = true;
      return () => {
        if (!on) return;
        on = false;
        hostResponders.delete(name);
        stop();
      };
    },

    async dropTopic(name, opts) {
      if (!controller)
        throw new BusError({
          code: 'bus_unavailable',
          message: 'No bus worker: KernelConfig.contracts is not set',
        });
      const r = await controller.drop(name, opts?.force ?? false);
      if (!r.ok) throw new BusError(r.error);
    },

    subscribe(topic, fn, opts) {
      if (!controller) throw new Error('No bus worker: KernelConfig.contracts is not set');
      return controller.subscribe({
        topic: topic.name,
        from: opts?.from ?? 'latest',
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the broker validated the value against the topic's schema
        fn: (r: BusRecord) => fn(r as TypedRecord<never>),
      });
    },

    watch(topic, onView, opts) {
      if (!controller) throw new Error('No bus worker: KernelConfig.contracts is not set');
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the broker validated every value against the topic's schema
      return controller.watch(topic.name, onView as OnView<unknown>, opts);
    },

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
      return [...slots.values()].map(snapshot);
    },

    inspect() {
      return inspectFeed.open();
    },

    pools() {
      const running = loader.pools();
      const out = new Map<string, PoolSnapshot>();
      for (const slot of slots.values()) {
        const name = slot.manifest.pool;
        if (name === undefined || slot.sup.state === 'stopped') continue;
        const g = slot.manifest.grants ?? DEFAULT_GRANTS;
        const pool: PoolSnapshot = out.get(name) ?? {
          name,
          members: [],
          running: name in running,
          grants: { publish: [], subscribe: [] },
          sharesDocument: false,
        };
        pool.members.push(slot.manifest.id);
        if (slot.manifest.surface && !pool.sharesDocument) {
          pool.sharesDocument = true;
          pool.warning = SHARED_DOCUMENT_WARNING;
        }
        for (const t of g.publish)
          if (!pool.grants.publish.includes(t)) pool.grants.publish.push(t);
        for (const t of g.subscribe)
          if (!pool.grants.subscribe.includes(t)) pool.grants.subscribe.push(t);
        if (g.navigate) pool.grants.navigate = true;
        out.set(name, pool);
      }
      return [...out.values()];
    },

    syncRoute() {
      void router?.sync();
    },

    async destroy() {
      // Before the first await: a subscribe callback or respond handler that
      // calls destroy() gets none of the records after it in its delivery.
      controller?.interrupt();
      clearInterval(tick);
      inspectFeed.destroy();
      observer?.disconnect();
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
      hostResponders.clear();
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
