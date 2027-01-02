/*
 * The bus worker's shell (design §6, plan m2-bus task 7). It owns the control
 * port: `boot` imports the contracts module and builds the broker, `attach` /
 * `detach` wire isolate ports to it, and it sends `beat`, `metrics` and
 * `error`. While the contracts load it accepts `attach` and `subscribe` and
 * buffers publishes, validating them in order once the broker exists
 * (ADR 0003, decision 8).
 *
 * `serve()` takes the worker scope as a parameter, so `worker.ts` is one line.
 */
import {
  isHostToBus,
  type BusToHost,
  type DeliveryConfig,
  type DurabilityDegraded,
  type ErrorCode,
  type HostToBus,
  textOf,
} from '@isoloop/protocol';
import { Broker } from '../broker/broker';
import { MemoryStorage } from '../engine/memory-storage';
import { TsEngine } from '../engine/ts-engine';
import type { LogStorage, StoredState } from '../engine/types';
import { takeBusLock } from '../storage/lock';
import { OpfsStorage } from '../storage/opfs';
import { control, type ControlTarget } from './control';
import { createEarly } from './early';
import { BootError, loadContracts } from './load-contracts';
import { startMetrics } from './metrics';
import type { Contracts } from '../contracts/topic';

/** The part of a worker scope the bus uses. */
export type BusScope = {
  postMessage(msg: BusToHost): void;
  addEventListener(type: 'message', fn: (e: MessageEvent<unknown>) => void): void;
};

export type ServeOptions = {
  /** Publishes buffered per port while contracts load. Default 1,000, the inbox limit. */
  inboxLimit?: number;
  /** Default `import()`. */
  importModule?: (url: string) => Promise<unknown>;
  /** Default `performance.now`. */
  now?: () => number;
  /**
   * Storage for persistent topics. Default `OpfsStorage` where sync access
   * handles exist (a dedicated worker), else `MemoryStorage`.
   */
  storage?: () => LogStorage;
  /** Default `navigator.storage.estimate()`; read every second while the bus keeps files. */
  estimate?: () => Promise<StorageEstimate>;
};

/** How long a restarting bus waits for the worker it replaces to release the files' lock. */
const RESTART_LOCK_WAIT_MS = 2000;

/**
 * Why the bus can't go on. With a contracts `code` the host doesn't restart it
 * (ADR 0003, decision 7); without one it does, as after a crash.
 */
type Failure = { code?: ErrorCode; message: string };

/** Wires the control port of a bus worker. Call once, with the worker's scope. */
export function serve(scope: BusScope, opts: ServeOptions = {}): void {
  const limit = opts.inboxLimit ?? 1000;
  const importModule = opts.importModule ?? ((url: string) => import(/* @vite-ignore */ url));
  const now = opts.now ?? (() => performance.now());
  const post = (msg: BusToHost): void => {
    scope.postMessage(msg);
  };

  let booted = false;
  let failed = false;
  /** What control messages act on, once booted. */
  let target: ControlTarget | undefined;
  const early = createEarly(limit, post);
  /** The heartbeat's interval, once `boot` starts it. */
  let beat: ReturnType<typeof setInterval> | undefined;

  /**
   * Stops taking messages and beating, posts the fatal error and drops what
   * was held before boot. The `isoloop-bus` lock and the storage's open files
   * stay held: the host terminates this worker when the error arrives, with
   * or without a `code`, and that releases both. Releasing the lock here with
   * the files still open would let the next bus take it and then fail to
   * open them.
   */
  const fatal = (f: Failure): void => {
    failed = true;
    clearInterval(beat);
    post({
      v: 1,
      t: 'error',
      p: { message: f.message, fatal: true, ...(f.code ? { code: f.code } : {}) },
    });
    early.close();
  };

  const startBeat = (everyMs: number): void => {
    let last = now();
    beat = setInterval(() => {
      const t = now();
      post({ v: 1, t: 'beat', p: { lagMs: Math.max(0, t - last - everyMs) } });
      last = t;
    }, everyMs);
  };

  /** An engine and broker on `storage`, with persistent topics restored from `stored`. */
  const build = async (
    list: Contracts,
    storage: LogStorage,
    stored: StoredState,
    dev: boolean,
    delivery: DeliveryConfig | undefined,
  ): Promise<{ b: Broker; restored: { topic: string; head: number }[] }> => {
    const engine = new TsEngine({ storage });
    const b = new Broker({
      contracts: list,
      engine,
      dev,
      ...(delivery ? { delivery } : {}),
      onWake: (isolateId, topic) => post({ v: 1, t: 'wake', p: { isolateId, topic } }),
      onSeed: (e) => post({ v: 1, t: 'seed', p: e }),
    });
    return { b, restored: await engine.restore(stored) };
  };

  const boot = async (p: Extract<HostToBus, { t: 'boot' }>['p']): Promise<void> => {
    startBeat(p.heartbeatMs ?? 100);
    let list: Contracts;
    try {
      list = await loadContracts(p.contractsUrl, p.topics, importModule);
    } catch (e) {
      fatal(
        e instanceof BootError
          ? { code: e.code, message: e.message }
          : { code: 'contracts_invalid', message: e instanceof Error ? e.message : textOf(e) },
      );
      return;
    }
    const dev = p.dev ?? false;
    const persistent = p.topics.some((t) => t.durability === 'persistent');
    let degraded: DurabilityDegraded | undefined;
    let storage: LogStorage;
    if (opts.storage) storage = opts.storage();
    else if (!persistent) storage = new MemoryStorage();
    else if (!OpfsStorage.available()) {
      // No sync access handles here: memory, with a warning (M2b task 15).
      storage = new MemoryStorage();
      degraded = 'no_sync_access';
    } else if (await takeBusLock(p.restart ? RESTART_LOCK_WAIT_MS : 0)) storage = new OpfsStorage();
    else {
      // Another tab's bus owns the files: this one runs everything in memory.
      storage = new MemoryStorage();
      degraded = 'another_tab';
    }
    let quarantined: string[] | undefined;
    let stored: StoredState;
    try {
      if (p.safeMode) quarantined = await storage.quarantineNewest();
      stored = await storage.open();
    } catch (e) {
      // The files couldn't be opened: run in memory rather than not at all.
      console.warn('[isoloop] persistent topics are in memory: storage failed to open', e);
      storage = new MemoryStorage();
      stored = await storage.open();
      degraded = 'open_failed';
    }
    let built: Awaited<ReturnType<typeof build>>;
    try {
      // Persistent topics come back from disk before anything is let in.
      built = await build(list, storage, stored, dev, p.delivery);
    } catch (e) {
      if (!(e instanceof DOMException)) {
        // A stored record broke the restore: a crash while loading. The host
        // restarts the bus, and after a second one boots it in safe mode.
        const message = e instanceof Error ? e.message : textOf(e);
        fatal({ message: `Restoring persistent topics failed: ${message}` });
        return;
      }
      // The files, not a record: run in memory, as when they don't open.
      console.warn('[isoloop] persistent topics are in memory: reading them back failed', e);
      storage = new MemoryStorage();
      try {
        built = await build(list, storage, await storage.open(), dev, p.delivery);
      } catch (err) {
        // Nothing on disk is read here: a crash, so the host restarts the bus.
        const message = err instanceof Error ? err.message : textOf(err);
        fatal({ message: `Running persistent topics in memory failed: ${message}` });
        return;
      }
      degraded = 'open_failed';
    }
    const { b, restored } = built;
    target = { b, storage, claim: early.claim, post, now };
    // On disk but no longer in the contracts, nor read by a seed: kept, not opened.
    const opened = new Set([...list.topics.map((t) => t.name), ...b.seedSources]);
    const orphanNames =
      storage.kind === 'opfs'
        ? stored.topics.map((t) => t.topic).filter((n) => !opened.has(n))
        : [];
    const orphaned =
      orphanNames.length > 0
        ? {
            names: orphanNames,
            bytes: (await Promise.all(orphanNames.map((n) => storage.bytes(n)))).reduce(
              (a, n) => a + n,
              0,
            ),
          }
        : undefined;
    // Seeds run where the files are (ADR 0003, decision 18). They mark their
    // topics before any port is attached; other topics don't wait.
    if (storage.kind === 'opfs') void b.seed();
    post({
      v: 1,
      t: 'ready',
      p: {
        engine: 'ts',
        storage: storage.kind,
        restored,
        ...(quarantined ? { quarantined } : {}),
        ...(degraded && persistent ? { degraded } : {}),
        ...(orphaned ? { orphaned } : {}),
      },
    });
    for (const msg of early.take()) control(msg, target);
    startMetrics(b, storage.kind, { now, post, estimate: opts.estimate });
  };

  scope.addEventListener('message', (e) => {
    const msg = e.data;
    if (!isHostToBus(msg) || failed) return;
    if (msg.t === 'boot') {
      if (booted) return;
      booted = true;
      void boot(msg.p);
      return;
    }
    if (target) control(msg, target);
    else early.wait(msg);
  });
}
