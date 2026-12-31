/*
 * What the kernel shows of itself: snapshots of its isolates, its pools, and
 * the inspection feed with its controls (ADR 0020). It keeps nothing of its
 * own: it reads the isolates, and asks the kernel to act.
 */
import {
  DEFAULT_DELIVERY_MAX,
  DEFAULT_DELIVERY_WINDOW_MS,
  type IdleReport,
  type InspectControl,
  type InspectIsolate,
  MAX_BLOCK_MS,
} from '@isoloop/protocol';
import { unavailable, type BusController } from '../bus/controller-types';
import { createInspectFeed, type InspectFeed } from '../inspect/inspect';
import { memoryMeasure, type MemoryWorker } from '../inspect/memory';
import type { Compositor } from '../render/compositor';
import type { IsolateSupervision, SupervisorInput } from '../supervisor/machine';
import { NO_BUS, noBus } from './bus-calls';
import { DEFAULT_GRANTS } from './config-rules';
import type {
  IsolateManifest,
  IsolateSnapshot,
  Kernel,
  KernelConfig,
  PoolSnapshot,
} from './kernel-types';
import type { LoadedWorker } from './loader';
import { sourceDetail, srcKind, type SourceScheme } from './sources';

/** ADR 0015, decision 6, in the words the guide and devtools use. */
const SHARED_DOCUMENT_WARNING = "Members of this pool can read each other's DOM and input.";

/** An isolate as this module sees it. The kernel owns it. */
export type ShownSlot = {
  readonly manifest: IsolateManifest;
  readonly sup: IsolateSupervision;
  readonly loaded: LoadedWorker | null;
  /** From the last beat. */
  readonly idle: IdleReport | undefined;
  /** Messages dropped so far. */
  readonly dropped: number;
};

export type Inspection<S extends ShownSlot> = {
  feed: InspectFeed;
  snapshot: (slot: S) => IsolateSnapshot;
  pools: () => PoolSnapshot[];
};

export function createInspection<S extends ShownSlot>(o: {
  config: Pick<KernelConfig, 'bus'>;
  sources: Readonly<Record<string, SourceScheme>>;
  slots: ReadonlyMap<string, S>;
  compositor: Pick<Compositor, 'stats'>;
  controller: () => BusController | undefined;
  /** The running pools, by name. */
  running: () => object;
  /** The page's kernel: what it replaced there counts here too. */
  kernel: () => Pick<Kernel, 'pools' | 'restart'>;
  feed: (slot: S, input: SupervisorInput) => void;
}): Inspection<S> {
  const { config, sources, slots, compositor, controller, running, kernel, feed } = o;
  /** The inspection feed's controls (ADR 0020, decision 6). */
  const inspectControl = (action: InspectControl, id: string, ms?: number): void => {
    const slot = slots.get(id);
    if (!slot) throw new Error(`No isolate "${id}"`);
    switch (action) {
      case 'restart':
        void kernel().restart(id);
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
        slot.loaded?.post({
          v: 1,
          t: 'block',
          p: { ms: Math.min(Math.max(0, ms ?? 0), MAX_BLOCK_MS) },
        });
        return;
    }
  };

  const snapshot = (slot: S): IsolateSnapshot => {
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

  // Chromium on a cross-origin isolated page; otherwise no memory figures (ADR 0020, decision 4).
  const measureMemory = memoryMeasure();
  const inspectFeed: InspectFeed = createInspectFeed({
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
    pools: () => kernel().pools(),
    busState: () => controller()?.state ?? 'none',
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
      const bus = controller();
      if (!bus) throw noBus();
      return bus.tap(spec, fn);
    },
    read: (topic, last) => controller()?.read(topic, last) ?? Promise.resolve(unavailable(NO_BUS)),
    control: inspectControl,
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

  return {
    feed: inspectFeed,
    snapshot,

    pools() {
      const live = running();
      const out = new Map<string, PoolSnapshot>();
      for (const slot of slots.values()) {
        const name = slot.manifest.pool;
        if (name === undefined || slot.sup.state === 'stopped') continue;
        const g = slot.manifest.grants ?? DEFAULT_GRANTS;
        const pool: PoolSnapshot = out.get(name) ?? {
          name,
          members: [],
          running: name in live,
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
  };
}
