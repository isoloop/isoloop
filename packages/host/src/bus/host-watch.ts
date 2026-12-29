/*
 * `kernel.watch` on the host: the one connection every watch shares, and the
 * watch code, which loads on the first call (ADR 0023, points 30 to 34 and 47).
 */
import {
  deepFreeze,
  DEFAULT_COMMIT_INTERVAL_MS,
  isBusToIsolate,
  type CallResult,
  type OnView,
  type WatchOptions,
} from '@isoloop/protocol';
import type { createWatchConnection, WatchConnection } from '@isoloop/protocol/watches';
import {
  HOST_CONNECTION_PREFIX,
  type BusController,
  type BusControllerOptions,
  type BusLink,
} from './controller-types';

/** A `kernel.watch` waiting for the watch code to load; `off` is set once it has started. */
type PendingWatch = {
  topic: string;
  onView: OnView<unknown>;
  opts: WatchOptions | undefined;
  off: (() => void) | undefined;
};

/** The one host connection every `kernel.watch` shares (ADR 0023, point 31). */
export const WATCH_CONNECTION_ID: string = `${HOST_CONNECTION_PREFIX}host:watch`;

export type HostWatch = {
  watch: BusController['watch'];
  /** Moves the watch connection to the current bus. */
  rebind(): void;
  /** The bus is down for good: every call fails with `r`. */
  fail(r: CallResult): void;
  destroy(): void;
};

export function createHostWatch(
  link: BusLink,
  o: Pick<BusControllerOptions, 'commitIntervalMs' | 'dev' | 'importWatches'>,
): HostWatch {
  let destroyed = false;
  /** `kernel.watch`: one host connection, made at the first watch. */
  let watchConn: WatchConnection | undefined;
  /** The port the host's watch connection is on. */
  let watchPort: MessagePort | null = null;
  /** Watches made before the watch code arrived; each starts when it does. */
  const pendingWatches = new Set<PendingWatch>();
  /** The watch code's `import()` while it's in flight; cleared when it fails, so the next watch retries. */
  let watchLoad: Promise<void> | undefined;

  /** (Re)connects the watch connection; on a new bus, every topic is watched again with `have`. */
  const bindWatch = (reattach: boolean): void => {
    if (!watchConn) return;
    const c = watchConn;
    watchPort?.close();
    const port = link.connect(WATCH_CONNECTION_ID, { publish: [], subscribe: ['*'] }, { reattach });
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
      isDown: link.down,
      now: () => performance.now(),
      onError: (err) => {
        console.error('[isoloop] kernel.watch', err);
      },
      delivered: () => {},
      ...(o.dev ? { freeze: deepFreeze } : {}),
    });
    watchConn = c;
    if (!link.down()) bindWatch(false);
    return c;
  };

  return {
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

    rebind() {
      bindWatch(true);
    },

    fail(r) {
      if (watchConn) {
        watchPort?.close();
        watchPort = null;
        watchConn.failCalls(r);
        watchConn.bind(null);
      }
    },

    destroy() {
      destroyed = true;
      pendingWatches.clear();
      if (watchConn) {
        watchPort?.close();
        watchPort = null;
        watchConn.dispose();
      }
    },
  };
}
