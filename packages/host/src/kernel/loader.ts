/*
 * Turns a manifest into a running worker (design §4.2): a module worker from
 * the bootstrap URL, then `init` with the bus port transferred. The bus
 * controller made that port and attached its other end to the bus worker.
 *
 * A manifest with `pool` (M2c, ADR 0001) joins a shared worker instead: the
 * pool's worker starts with its first member and is terminated after its
 * last, and every message to a member names it in `isolate`.
 */
import { PROTOCOL, type Grants, type HostToIsolate, type InitSource } from '@isoloop/protocol';

/** Where one isolate runs: its own worker, or a member's place in a pool. */
export type LoadedWorker = {
  /** The worker it runs in; shared with the other members in a pool. */
  worker: Worker;
  /** The pool's name, or undefined for an own worker. */
  pool: string | undefined;
  /**
   * The URL its worker was started from. For the tiny `@isoloop/runtime/worker`
   * entry, as `@isoloop/vite` marks it (`ENTRY_MARK`), each worker gets a
   * fragment of its own, so a memory measurement can tell workers apart
   * (ADR 0020, decision 4). Other bootstrap URLs are used as given.
   */
  url: string;
  /** Sends to this isolate (naming it in `isolate` in a pool). */
  post(msg: HostToIsolate, transfer?: Transferable[]): void;
  /**
   * True for a message from this isolate: everything from an own worker; in
   * a pool, what names this member, plus what is about the whole worker
   * (`beat`, which names no one).
   */
  mine(msg: unknown): boolean;
  /**
   * Ends this isolate: terminates an own worker; leaves a pool, terminating
   * the pool's worker after its last member.
   */
  terminate(): void;
};

export type LoadOptions = {
  bootstrapUrl: string;
  id: string;
  src: string;
  config: unknown;
  grants: Grants;
  renderFmt: string;
  heartbeatMs: number;
  /** `KernelConfig.bus.commitIntervalMs` (ADR 0016, decision 1). */
  commitIntervalMs?: number;
  /** The isolate's end of its bus connection; transferred in `init`. */
  busPort: MessagePort;
  /** Waking from suspension: `latest` subscriptions resume from `committed` (ADR 0001). */
  wake?: boolean;
  /** Named pool to join (ADR 0001, ADR 0015). */
  pool?: string;
  /** `KernelConfig.dev`: the runtime deep-freezes watched values (ADR 0023, point 40). */
  dev?: boolean;
  /**
   * Set when `src` names a source scheme (ADR 0027): `src` goes to the worker
   * as written, with the scheme's loader resolved against the document.
   */
  source?: { scheme: string; rest: string; loader: string; data: unknown };
  /** A pool member's instance token (ADR 0023, point 36), sent in `init`. */
  token?: string;
};

/**
 * Called when a pool's worker starts, before its first `init`: wires the
 * pool's hub (ADR 0023, point 35) and returns what ends it, called when the
 * worker is terminated after its last member.
 */
export type PoolHubHook = (pool: string, worker: Worker) => () => void;

const sourceOf = (s: NonNullable<LoadOptions['source']>): InitSource => ({
  scheme: s.scheme,
  loader: new URL(s.loader, document.baseURI).href,
  rest: s.rest,
  data: s.data,
});

const initOf = (o: LoadOptions): HostToIsolate => ({
  v: 1,
  t: 'init',
  ...(o.pool === undefined ? {} : { isolate: o.id }),
  p: {
    isolateId: o.id,
    protocol: { min: PROTOCOL.min, max: PROTOCOL.v },
    renderFmt: o.renderFmt,
    config: o.config,
    grants: o.grants,
    busPort: o.busPort,
    heartbeatMs: o.heartbeatMs,
    ...(o.commitIntervalMs === undefined ? {} : { commitIntervalMs: o.commitIntervalMs }),
    ...(o.source === undefined
      ? { src: new URL(o.src, document.baseURI).href }
      : { src: o.src, source: sourceOf(o.source) }),
    ...(o.wake ? { wake: true } : {}),
    ...(o.dev ? { dev: true } : {}),
    ...(o.token === undefined ? {} : { token: o.token }),
  },
});

/** A pool's shared worker and the isolates in it. */
type Pool = {
  worker: Worker;
  url: string;
  members: Set<string>;
  /** Ends the pool's hub, if it has one. */
  endHub: (() => void) | undefined;
};

let serial = 0;

/**
 * The fragment `@isoloop/vite` puts on `@isoloop/runtime/worker`'s URL in
 * `virtual:isoloop/workers`: the tiny entry no chunk imports, so the kernel
 * may start each worker from it with a fragment of its own (ADR 0020,
 * decision 4). Internal: an app passing its own URLs gets no memory figures
 * per isolate unless it adds the mark to that entry's URL.
 */
export const ENTRY_MARK = '#isoloop-entry';

/**
 * The bootstrap URL with a fragment naming one worker. Every isolate starts
 * from the same bootstrap, and `measureUserAgentSpecificMemory()` attributes
 * memory by worker URL, fragment included, so each worker needs its own.
 *
 * Only for the tiny `@isoloop/runtime/worker` entry: a module URL with a
 * fragment is a module of its own, so a worker started that way from
 * `@isoloop/runtime/bootstrap` evaluates the bootstrap twice once a shared
 * chunk imports it back by its plain URL.
 */
export function workerUrl(bootstrapUrl: string): string {
  const base = bootstrapUrl.endsWith(ENTRY_MARK)
    ? bootstrapUrl.slice(0, -ENTRY_MARK.length)
    : bootstrapUrl;
  return `${base}#isoloop-worker=${++serial}`;
}

export type Loader = {
  load(o: LoadOptions): LoadedWorker;
  /** Workers running now: an own worker or a pool each count once (ADR 0001 budget). */
  workers(): number;
  /** Each running pool's members, by pool name. */
  pools(): Record<string, readonly string[]>;
  /**
   * A worker started from a marked URL reported no tiny entry in its `ready`:
   * the mark was wrong, so later workers start from the URL as given.
   */
  entryDenied(bootstrapUrl: string): void;
};

/** Sends a new worker its `init`. One that can't be sent, as when `config` can't be copied, ends it. */
const begin = (w: LoadedWorker, o: LoadOptions): LoadedWorker => {
  try {
    w.worker.postMessage(initOf(o), [o.busPort]);
  } catch (err) {
    w.terminate();
    throw err;
  }
  return w;
};

export function createLoader(hooks: { hub?: PoolHubHook } = {}): Loader {
  const pools = new Map<string, Pool>();
  let own = 0;
  /** Marked URLs whose worker turned out not to run the tiny entry. */
  const denied = new Set<string>();
  const urlOf = (bootstrapUrl: string): string => {
    if (!bootstrapUrl.endsWith(ENTRY_MARK)) return bootstrapUrl;
    // A wrongly marked URL starts without any fragment, so its bootstrap loads once.
    if (denied.has(bootstrapUrl)) return bootstrapUrl.slice(0, -ENTRY_MARK.length);
    return workerUrl(bootstrapUrl);
  };

  const loadOwn = (o: LoadOptions): LoadedWorker => {
    const url = urlOf(o.bootstrapUrl);
    const worker = new Worker(url, { type: 'module', name: o.id });
    own++;
    let ended = false;
    const loaded: LoadedWorker = {
      worker,
      pool: undefined,
      url,
      post: (msg, transfer = []) => {
        worker.postMessage(msg, transfer);
      },
      mine: () => true,
      terminate: () => {
        if (ended) return;
        ended = true;
        own--;
        worker.terminate();
      },
    };
    return begin(loaded, o);
  };

  const loadMember = (o: LoadOptions, name: string): LoadedWorker => {
    let pool = pools.get(name);
    if (!pool) {
      const url = urlOf(o.bootstrapUrl);
      const worker = new Worker(url, { type: 'module', name: `pool:${name}` });
      // Its hub port goes out before the first `init`, so it's there when members watch.
      pool = { worker, url, members: new Set(), endHub: hooks.hub?.(name, worker) };
      pools.set(name, pool);
    }
    const p = pool;
    p.members.add(o.id);
    let ended = false;
    const loaded: LoadedWorker = {
      worker: p.worker,
      pool: name,
      url: p.url,
      post: (msg, transfer = []) => {
        p.worker.postMessage({ ...msg, isolate: o.id }, transfer);
      },
      mine: (msg) => {
        const isolate: unknown =
          typeof msg === 'object' && msg !== null ? Reflect.get(msg, 'isolate') : undefined;
        return isolate === undefined || isolate === o.id;
      },
      terminate: () => {
        if (ended) return;
        ended = true;
        p.members.delete(o.id);
        if (p.members.size > 0) {
          // The others keep the worker: drop this member inside it too, now.
          // (After its `bye` it is gone already, and this is ignored.)
          p.worker.postMessage({
            v: 1,
            t: 'shutdown',
            isolate: o.id,
            p: { reason: 'stop', graceMs: 0 },
          } satisfies HostToIsolate);
          return;
        }
        p.worker.terminate();
        p.endHub?.();
        if (pools.get(name) === p) pools.delete(name);
      },
    };
    return begin(loaded, o);
  };

  return {
    load: (o) => (o.pool === undefined ? loadOwn(o) : loadMember(o, o.pool)),
    workers: () => own + pools.size,
    pools: () => Object.fromEntries([...pools].map(([name, p]) => [name, [...p.members]])),
    entryDenied: (bootstrapUrl) => {
      denied.add(bootstrapUrl);
    },
  };
}
