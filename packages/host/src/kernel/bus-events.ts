/*
 * What the kernel does with what the bus controller reports: most of it is an
 * event for the page, and the isolates are woken, given a new port, or failed
 * for good. It keeps what `spawn` and the router ask about the bus later.
 */
import { routeTopic } from '@isoloop/protocol';
import {
  HOST_CONNECTION_PREFIX,
  type BusController,
  type BusControllerEvents,
} from '../bus/controller-types';
import type { InspectFeed } from '../inspect/inspect';
import type { Router } from '../router/router';
import type { SupervisorInput } from '../supervisor/machine';
import { DEFAULT_GRANTS } from './config-rules';
import type { IsolateManifest, KernelEvent, KernelEvents } from './kernel-types';
import type { LoadedWorker } from './loader';
import { membership } from './pool-rules';
import type { Sleep, SleepSlot } from './sleep';

/** `bus:quota` fires once storage use reaches this share of the quota. */
const QUOTA_WARN = 0.8;

/** An isolate as this module sees it. The kernel owns it. */
export type BusSlot = {
  readonly manifest: IsolateManifest;
  readonly loaded: LoadedWorker | null;
  readonly token: string | undefined;
};

export type BusEvents = {
  /** For the controller. */
  events: BusControllerEvents;
  /** The bus couldn't load its contracts, so no isolate can run. */
  contractsFailed: () => boolean;
  /** By the last metrics, an isolate subscribes to the route topic. */
  routeWatched: () => boolean;
};

export function createBusEvents<S extends BusSlot & SleepSlot>(o: {
  slots: ReadonlyMap<string, S>;
  /** Functions, since all three are made after this. */
  controller: () => BusController | undefined;
  router: () => Router | undefined;
  sleep: () => Pick<Sleep<S>, 'warnLossy'>;
  inspect: Pick<InspectFeed, 'metrics'>;
  feed: (slot: S, input: SupervisorInput) => void;
  emit: <E extends KernelEvent>(event: E, data: KernelEvents[E]) => void;
}): BusEvents {
  const { slots, router, sleep, inspect, feed, emit } = o;
  let contractsFailed = false;
  /** For the basePath warning. */
  let routeWatched = false;
  /** `bus:quota` was emitted and storage use hasn't dropped below the mark since. */
  let quotaWarned = false;
  /** Visual isolates wake only when seen (ADR 0001). */
  const wakeHeadless = (slot: S): void => {
    if (!slot.manifest.surface) feed(slot, { k: 'wake' });
  };
  const events: BusControllerEvents = {
    ready: (first) => {
      emit('bus:ready', { first });
      if (first) return;
      // The new bus starts with an empty route topic (ADR 0002, ADR 0007).
      void router()?.sync(true);
      // It also forgot what suspended isolates were waiting for: wake the headless ones.
      for (const slot of slots.values()) wakeHeadless(slot);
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
      sleep().warnLossy(m.subscriptions);
      if (m.storage && m.storage.quota > 0) {
        const high = m.storage.usage >= m.storage.quota * QUOTA_WARN;
        if (high && !quotaWarned) emit('bus:quota', m.storage);
        quotaWarned = high;
      }
      routeWatched = m.subscriptions.some(
        (x) => x.topic === routeTopic.name && !x.consumer.startsWith(HOST_CONNECTION_PREFIX),
      );
      inspect.metrics(m);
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
      if (slot) wakeHeadless(slot);
    },
    reattach: (id) => {
      const slot = slots.get(id);
      const controller = o.controller();
      const loaded = slot?.loaded;
      if (!loaded || !controller) return;
      let port: MessagePort | undefined;
      try {
        const { bus, grants } = slot.manifest;
        if (bus?.onReset !== 'restart' || controller.state === 'failed')
          port = controller.connect(id, grants ?? DEFAULT_GRANTS, {
            reattach: true,
            ...membership(slot),
          });
      } catch (err) {
        // Its `grants` no longer copy, or a getter threw: it crashes, and the others reconnect.
        const message = err instanceof Error ? err.message : String(err);
        feed(slot, { k: 'error', at: performance.now(), fatal: true, message });
        return;
      }
      if (!port) {
        feed(slot, { k: 'respawn' });
        return;
      }
      // A getter of the manifest restarted it: its next worker makes its own connection.
      if (slot.loaded === loaded)
        loaded.post({ v: 1, t: 'reattach', p: { busPort: port } }, [port]);
      else controller.detach(id);
    },
  };
  return { events, contractsFailed: () => contractsFailed, routeWatched: () => routeWatched };
}
