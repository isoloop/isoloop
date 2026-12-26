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
  isRequestVia,
  REQUEST_VIA,
  isSystemTopic,
  type BusMetrics,
  type BusToHost,
  type BusToIsolate,
  type CallResult,
  type DeliveryConfig,
  type DurabilityDegraded,
  type ErrorCode,
  type HostToBus,
  MAX_READ,
  type TopicConfig,
  type TopicWatchMetrics,
} from '@isoloop/protocol';
import { Broker, publishId, type BrokerStats } from '../broker/broker';
import type { BusPort } from '../broker/connection';
import type { WatchStats } from '../broker/watch';
import { MemoryStorage } from '../engine/memory-storage';
import { TsEngine } from '../engine/ts-engine';
import type { LogStorage, StoredState } from '../engine/types';
import { takeBusLock } from '../storage/lock';
import { OpfsStorage } from '../storage/opfs';
import { recordPreview } from './preview';
import { openTap } from './tap';
import { deliveryRates } from './rates';
import { isContracts, topicConfig, type Contracts } from '../contracts/topic';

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

/** Storage use at or past this share of the quota counts as full (M2b task 14). */
const FULL = 1;

/** How long a restarting bus waits for the worker it replaces to release the files' lock. */
const RESTART_LOCK_WAIT_MS = 2000;

/** How often metrics are sampled and retention runs (design §6.2, §6.3). */
const METRICS_MS = 1000;

/**
 * Why the bus can't go on. With a contracts `code` the host doesn't restart it
 * (ADR 0003, decision 7); without one it does, as after a crash.
 */
type Failure = { code?: ErrorCode; message: string };

/** A contracts load failure: deterministic, so the host doesn't retry it (ADR 0003, decision 7). */
class BootError extends Error {
  readonly code: ErrorCode;
  constructor(code: ErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

const CONTRACT_CODES: ReadonlySet<string> = new Set(['contracts_invalid', 'reserved_topic']);

/** A `ContractsError` thrown while the module evaluated, from any copy of this package. */
function contractsCode(e: unknown): ErrorCode | undefined {
  if (typeof e !== 'object' || e === null || !('code' in e)) return undefined;
  const code: unknown = e.code;
  return typeof code === 'string' && CONTRACT_CODES.has(code)
    ? (code as ErrorCode) // oxlint-disable-line typescript/no-unsafe-type-assertion -- checked against the set
    : undefined;
}

/** A topic row's watcher figures (ADR 0023, point 25), once it has had a watch. */
function watchRow(w: WatchStats | undefined): { watch?: TopicWatchMetrics } {
  if (!w) return {};
  const { watches, liveKeys, records, values, members, snapshotKeys } = w;
  return {
    watch: {
      watches,
      liveKeys,
      transport: 'messages',
      records,
      values,
      ...(members === undefined ? {} : { members }),
      ...(snapshotKeys === undefined ? {} : { snapshotKeys }),
    },
  };
}

/** Topic configs as a canonical string, so key order doesn't matter. */
function canonical(cfg: TopicConfig): string {
  return JSON.stringify(cfg, (_key, v: unknown) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) return v;
    const keys = Object.keys(v);
    keys.sort();
    return Object.fromEntries(keys.map((k) => [k, Reflect.get(v, k)]));
  });
}

/** Names of topics that differ between the module and the host's list, or exist in only one. */
export function mismatchedTopics(module: Contracts, host: readonly TopicConfig[]): string[] {
  const ours = new Map(module.topics.map((t) => [t.name, canonical(topicConfig(t))]));
  const theirs = new Map(host.map((t) => [t.name, canonical(t)]));
  const names = new Set([...ours.keys(), ...theirs.keys()]);
  const differ = [...names].filter((n) => ours.get(n) !== theirs.get(n));
  differ.sort();
  return differ;
}

/** Imports the contracts module and checks it against the host's list (ADR 0003, decisions 4–7). */
export async function loadContracts(
  url: string,
  host: readonly TopicConfig[],
  importModule: (url: string) => Promise<unknown>,
): Promise<Contracts> {
  let mod: unknown;
  try {
    mod = await importModule(url);
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    const code = contractsCode(e);
    if (code) throw new BootError(code, message);
    throw new BootError('contracts_failed', `Could not import contracts from ${url}: ${message}`);
  }
  const list: unknown =
    typeof mod === 'object' && mod !== null && 'default' in mod ? mod.default : undefined;
  if (!isContracts(list)) {
    throw new BootError(
      'contracts_invalid',
      `${url} has no contracts() default export (ADR 0003, decision 4)`,
    );
  }
  const reserved = list.topics.filter((t) => isSystemTopic(t.name)).map((t) => t.name);
  if (reserved.length > 0) {
    throw new BootError(
      'reserved_topic',
      `isoloop.* topics belong to the kernel: ${reserved.join(', ')}`,
    );
  }
  const differ = mismatchedTopics(list, host);
  if (differ.length > 0) {
    throw new BootError(
      'contracts_mismatch',
      `The contracts at ${url} differ from the host's for: ${differ.join(', ')}`,
    );
  }
  return list;
}

/** A `MessagePort` as a broker `BusPort`, holding messages until the broker listens. */
type HeldPort = BusPort & { held: unknown[] };

function holdPort(
  port: MessagePort,
  limit: number,
  reject: (port: MessagePort, re: string) => void,
): HeldPort {
  let handler: ((msg: unknown) => void) | undefined;
  let buffered = 0;
  const held: HeldPort = {
    held: [],
    post(msg: BusToIsolate) {
      port.postMessage(msg);
    },
    onMessage(h) {
      handler = h;
      for (const msg of held.held.splice(0)) h(msg);
    },
    close() {
      // What a closed port buffered is dropped: its isolate was stopped before the broker took it.
      held.held.length = 0;
      port.close();
    },
  };
  port.addEventListener('message', (e: MessageEvent<unknown>) => {
    if (handler) {
      handler(e.data);
      return;
    }
    const msg = e.data;
    if (isPublishes(msg)) {
      // Each record counts against the limit, as if sent alone: the records
      // that fit are held, the rest are answered `bus_unavailable` now.
      const room = Math.max(0, limit - buffered);
      const kept = msg.p.records.slice(0, room);
      for (const r of msg.p.records.slice(room)) {
        const id: unknown = typeof r === 'object' && r !== null ? Reflect.get(r, 'id') : undefined;
        if (typeof id === 'string') reject(port, id);
      }
      if (kept.length === 0) return;
      buffered += kept.length;
      held.held.push({ ...msg, p: { ...msg.p, records: kept } });
      return;
    }
    if (isPublishLike(msg)) {
      if (buffered >= limit) {
        if (typeof msg.id === 'string') reject(port, msg.id);
        return;
      }
      buffered++;
    }
    held.held.push(msg);
  });
  port.start();
  return held;
}

const isPublishes = (m: unknown): m is { t: 'publishes'; p: { records: unknown[] } } =>
  typeof m === 'object' &&
  m !== null &&
  't' in m &&
  m.t === 'publishes' &&
  'p' in m &&
  typeof m.p === 'object' &&
  m.p !== null &&
  'records' in m.p &&
  Array.isArray(m.p.records);

const isPublishLike = (m: unknown): m is { t: string; id?: unknown } =>
  typeof m === 'object' && m !== null && 't' in m && (m.t === 'publish' || m.t === 'request');

const unavailable = (what: string): CallResult => ({
  ok: false,
  error: {
    code: 'bus_unavailable',
    message: `${what}: the bus buffer is full while contracts load`,
  },
});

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
  let broker: Broker | undefined;
  /** The storage the broker's engine writes to, once booted. */
  let currentStorage: LogStorage | undefined;
  /** Control messages that arrived before the broker, replayed in order. */
  const early: HostToBus[] = [];
  /**
   * Ports attached before the broker, by the port each `attach` brought: they
   * buffer what their isolate sends. Keyed by port, not id, so a replayed
   * `attach` takes its own port even when the id was detached and attached
   * again before boot (#648).
   */
  const heldPorts = new Map<MessagePort, HeldPort>();
  /** Each id's latest port attached before the broker, closed by a `detach` or a later `attach`. */
  const ports = new Map<string, HeldPort>();
  let earlyPublishes = 0;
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
    for (const p of heldPorts.values()) p.close();
    heldPorts.clear();
    ports.clear();
    early.length = 0;
  };

  const control = (msg: HostToBus, b: Broker): void => {
    switch (msg.t) {
      case 'boot':
        return;
      case 'attach': {
        const port = heldPorts.get(msg.p.port) ?? held(msg.p.port);
        heldPorts.delete(msg.p.port);
        if (ports.get(msg.p.isolateId) === port) ports.delete(msg.p.isolateId);
        b.attach(msg.p.isolateId, msg.p.grants, port, {
          reattach: msg.p.reattach ?? false,
          ...(msg.p.pool === undefined ? {} : { pool: msg.p.pool }),
          ...(msg.p.token === undefined ? {} : { token: msg.p.token }),
          ...(msg.p.hub ? { hub: true } : {}),
        });
        return;
      }
      case 'detach':
        b.detach(msg.p.isolateId, msg.p.keepOffsets, {
          wake: msg.p.wake ?? false,
          suspended: msg.p.suspended ?? false,
        });
        return;
      case 'publish': {
        const { id } = msg;
        // Only the main thread holds the control port. `kernel.publish` refuses
        // isoloop.* there, so a system-topic publish here is the kernel's own.
        const from = isSystemTopic(msg.p.topic)
          ? ({ kind: 'kernel' } as const)
          : ({ kind: 'host' } as const);
        void b.publish(from, msg.p.topic, msg.p.key, msg.p.value, publishId(msg.p)).then((r) => {
          if (id !== undefined) post({ v: 1, t: 'result', re: id, p: r });
        });
        return;
      }
      case 'request': {
        const { id } = msg;
        if (id === undefined) return; // nowhere to send the answer
        const answer = (p: CallResult): void => post({ v: 1, t: 'result', re: id, p });
        const key: unknown = msg.p.key;
        const via: unknown = msg.p.via;
        const timeoutMs: unknown = msg.p.timeoutMs;
        if (key !== undefined && typeof key !== 'string')
          return answer({ ok: false, error: { code: 'invalid', message: 'key must be a string' } });
        if (via !== undefined && !isRequestVia(via))
          return answer({
            ok: false,
            error: { code: 'invalid', message: `via must be one of ${REQUEST_VIA.join(', ')}` },
          });
        b.request(
          msg.p.topic,
          key,
          msg.p.value,
          {
            id,
            timeoutMs: typeof timeoutMs === 'number' ? timeoutMs : 0,
            ...(via === undefined ? {} : { via }),
          },
          answer,
          publishId(msg.p),
        );
        return;
      }
      case 'flush': {
        const { id } = msg;
        void b.flush().then(
          () =>
            id !== undefined && post({ v: 1, t: 'result', re: id, p: { ok: true, value: null } }),
          (e: unknown) =>
            id !== undefined &&
            post({
              v: 1,
              t: 'result',
              re: id,
              p: {
                ok: false,
                error: { code: 'bus_unavailable', message: `flush: write failed: ${String(e)}` },
              },
            }),
        );
        return;
      }
      case 'drop': {
        const { id } = msg;
        const answer = (p: CallResult): void => {
          if (id !== undefined) post({ v: 1, t: 'result', re: id, p });
        };
        const refusal = b.dropRefusal(msg.p.topic, msg.p.force);
        if (refusal) return answer(refusal);
        void currentStorage?.deleteTopic(msg.p.topic).then(
          (deleted) =>
            answer(
              deleted
                ? { ok: true, value: null }
                : {
                    ok: false,
                    error: { code: 'unknown_topic', message: `no stored topic ${msg.p.topic}` },
                  },
            ),
          (e: unknown) =>
            answer({
              ok: false,
              error: { code: 'bus_unavailable', message: `drop ${msg.p.topic}: ${String(e)}` },
            }),
        );
        return;
      }
      case 'tap':
        openTap(b, {
          topics: Array.isArray(msg.p.topics)
            ? msg.p.topics.filter((x) => typeof x === 'string')
            : [],
          ...(msg.p.maxPerSec === undefined ? {} : { maxPerSec: msg.p.maxPerSec }),
          port: msg.p.port,
          now,
        });
        return;
      case 'read': {
        const { id } = msg;
        if (id === undefined) return;
        const answer = (p: CallResult): void => post({ v: 1, t: 'result', re: id, p });
        const topic = msg.p.topic;
        const last: unknown = msg.p.last;
        if (typeof last !== 'number' || !Number.isInteger(last) || last < 1)
          return answer({
            ok: false,
            error: { code: 'invalid', message: 'last must be a positive whole number' },
          });
        void b.read(topic, Math.min(last, MAX_READ)).then(
          (r) =>
            answer(
              r.ok
                ? { ok: true, value: r.records.map((rec) => recordPreview(topic, rec)) }
                : { ok: false, error: r.error },
            ),
          (e: unknown) =>
            answer({
              ok: false,
              error: { code: 'bus_unavailable', message: `read ${topic}: ${String(e)}` },
            }),
        );
        return;
      }
      default: {
        const never: never = msg;
        return never;
      }
    }
  };

  const held = (port: MessagePort): HeldPort =>
    holdPort(port, limit, (p, re) => {
      p.postMessage({ v: 1, t: 'result', re, p: unavailable('publish') } satisfies BusToIsolate);
    });

  /** Before the broker: keep what can wait, hold ports, reject publishes past the limit. */
  const wait = (msg: HostToBus): void => {
    switch (msg.t) {
      case 'attach': {
        ports.get(msg.p.isolateId)?.close();
        const port = held(msg.p.port);
        heldPorts.set(msg.p.port, port);
        ports.set(msg.p.isolateId, port);
        break;
      }
      case 'detach':
        ports.get(msg.p.isolateId)?.close();
        ports.delete(msg.p.isolateId);
        break;
      case 'publish':
      case 'request':
        if (earlyPublishes >= limit) {
          if (msg.id !== undefined)
            post({ v: 1, t: 'result', re: msg.id, p: unavailable(`kernel.${msg.t}`) });
          return;
        }
        earlyPublishes++;
        break;
      case 'drop':
      case 'tap':
      case 'read':
        early.push(msg);
        return;
      case 'flush':
        // Nothing is written before the broker exists.
        if (msg.id !== undefined)
          post({ v: 1, t: 'result', re: msg.id, p: { ok: true, value: null } });
        return;
      case 'boot':
        return;
    }
    early.push(msg);
  };

  const startBeat = (everyMs: number): void => {
    let last = now();
    beat = setInterval(() => {
      const t = now();
      post({ v: 1, t: 'beat', p: { lagMs: Math.max(0, t - last - everyMs) } });
      last = t;
    }, everyMs);
  };

  const startMetrics = (b: Broker, kind: LogStorage['kind']): void => {
    let prev: BrokerStats = b.stats();
    let at = now();
    let storage: BusMetrics['storage'];
    const estimate = opts.estimate ?? (() => navigator.storage.estimate());
    /** Reads the origin's storage use: it goes into the next metrics, and tells the broker when it's full. */
    const sample = (): void => {
      if (kind !== 'opfs') return;
      estimate().then(
        (e) => {
          const usage = e.usage ?? 0;
          const quota = e.quota ?? 0;
          storage = { usage, quota };
          b.setStorageFull(quota > 0 && usage >= quota * FULL);
        },
        () => {},
      );
    };
    sample();
    setInterval(() => {
      sample();
      b.compact();
      const stats = b.stats();
      const t = now();
      const secs = Math.max(0.001, (t - at) / 1000);
      const before = new Map(prev.topics.map((x) => [x.topic, x]));
      const watched = new Map(stats.watches.map((x) => [x.topic, x]));
      const metrics: BusMetrics = {
        topics: stats.topics.map((x) => ({
          topic: x.topic,
          recordsPerSec: (x.records - (before.get(x.topic)?.records ?? 0)) / secs,
          bytesPerSec: (x.bytes - (before.get(x.topic)?.bytes ?? 0)) / secs,
          head: x.head,
          retained: x.retained,
          ...watchRow(watched.get(x.topic)),
        })),
        ...deliveryRates(prev, stats, secs),
        rejected: stats.rejected,
        ...(storage ? { storage } : {}),
      };
      prev = stats;
      at = t;
      post({ v: 1, t: 'metrics', p: metrics });
    }, METRICS_MS);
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
          : { code: 'contracts_invalid', message: e instanceof Error ? e.message : String(e) },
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
        const message = e instanceof Error ? e.message : String(e);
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
        const message = err instanceof Error ? err.message : String(err);
        fatal({ message: `Running persistent topics in memory failed: ${message}` });
        return;
      }
      degraded = 'open_failed';
    }
    const { b, restored } = built;
    broker = b;
    currentStorage = storage;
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
    for (const msg of early.splice(0)) control(msg, b);
    startMetrics(b, storage.kind);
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
    if (broker) control(msg, broker);
    else wait(msg);
  });
}
