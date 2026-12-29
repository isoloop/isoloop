/*
 * The bus controller (design §1, ADR 0005, ADR 0007). Starts the bus worker
 * before any isolate, gives each isolate a MessageChannel end wired to the
 * bus (`attach`), carries `kernel.publish` / `kernel.subscribe` /
 * `kernel.watch`, and
 * supervises the bus with the same state machine as isolates: on a crash it
 * starts a new bus worker and asks the kernel to `reattach` every connected
 * isolate instead of restarting it. The host's own connections are in
 * `host-subscriptions.ts`, `responders.ts` and `host-watch.ts`.
 *
 * Contract errors (ADR 0003, decision 7) are fatal and never retried.
 */
import {
  topicConfigOf,
  type BusToHost,
  type BusToTap,
  type CallResult,
  type Grants,
  type HostToBus,
  isBusToHost,
  isBusToTap,
  notEncodable,
} from '@isoloop/protocol';
import {
  initialSupervision,
  step,
  type SupervisorEffect,
  type SupervisorInput,
} from '../supervisor/machine';
import {
  deadPort,
  HOST_CONNECTION_PREFIX,
  unavailable,
  type BusController,
  type BusControllerOptions,
  type BusFailure,
  type BusLink,
  type TapSpec,
} from './controller-types';
import { createHostSubscriptions } from './host-subscriptions';
import { createHostWatch, WATCH_CONNECTION_ID } from './host-watch';
import { createResponders } from './responders';

/** A pool hub's connection id; one per pool worker, so a pool started again gets a new one. */
const hubConnectionId = (pool: string, n: number): string =>
  `${HOST_CONNECTION_PREFIX}hub:${pool}:${n}`;

/** A hub's grants are ignored: each member's are checked at its `join` (ADR 0023, point 37). */
const NO_GRANTS: Grants = { publish: [], subscribe: [] };

type Conn = { grants: Grants; gen: number };

/** A crash this soon after `ready` still counts as one while loading (ADR 0007, decision 5). */
export const SAFE_MODE_WINDOW_MS = 2000;
/** Crashes while loading, in a row, before the next bus boots in safe mode. */
const SAFE_MODE_AFTER = 2;

type PendingPublish = {
  resolve: (r: CallResult) => void;
  sentTo: number | undefined;
  /** A `kernel.publish`, sent again if the bus dies before answering it (ADR 0007, step 6). */
  resend?: HostToBus;
};

/** A random epoch for the host's publish ids: one per page load (controller). */
const randomEpoch = (): number => crypto.getRandomValues(new Uint32Array(1))[0] ?? 0;

export function createBusController(o: BusControllerOptions): BusController {
  const limit = o.inboxLimit ?? 1000;
  const topics = o.contracts.list.topics.map(topicConfigOf);
  let sup = initialSupervision(performance.now());
  let worker: Worker | null = null;
  /** Generation of the live bus worker, or of the next one while none runs. */
  let gen = 0;
  let everReady = false;
  /** When the live bus worker sent `ready`; unset while it loads. */
  let readyAt: number | undefined;
  /** Crashes during or right after loading, in a row. */
  let loadCrashes = 0;
  let fatal = false;
  let destroyed = false;
  /** Counts `interrupt()` calls: a delivery stops when it changes under it. */
  let interrupts = 0;
  let spawnTimer: ReturnType<typeof setTimeout> | undefined;
  /** Control messages waiting for a worker. */
  const queue: { msg: HostToBus; transfer: Transferable[] }[] = [];
  const conns = new Map<string, Conn>();
  const results = new Map<string, PendingPublish>();
  let nextId = 0;
  /** The host's publish ids (ADR 0007, step 6): its instance, and a counter. */
  const epoch = randomEpoch();
  let seq = 0;
  /** Bus workers started after a crash, for the inspection feed. */
  let restarts = 0;
  /** Open taps, each on its own port to the bus worker of generation `gen`. */
  const taps = new Map<
    number,
    { spec: TapSpec; fn: (m: BusToTap) => void; port: MessagePort | null; gen: number }
  >();
  /** Pool hubs by connection id, each with where its worker's end goes. */
  const hubs = new Map<
    string,
    { pool: string; deliver: (port: MessagePort, reattach: boolean) => void }
  >();
  let hubSerial = 0;

  /**
   * Sends to the bus worker, or queues while none runs. A call whose value
   * can't be copied (a function, a getter that throws...) rejects here and is
   * forgotten, so that it stops neither the messages behind it nor a restart.
   */
  const send = (msg: HostToBus, transfer: Transferable[] = []): void => {
    if (!worker) {
      queue.push({ msg, transfer });
      return;
    }
    try {
      worker.postMessage(msg, transfer);
    } catch (err) {
      if (msg.id === undefined) throw err;
      // No entry: a getter ended the bus, which queued the call again after it rejected.
      const call = results.get(msg.id);
      results.delete(msg.id);
      call?.resolve(notEncodable(err));
    }
  };

  const down = (): boolean => fatal || sup.state === 'failed';

  /** No bus runs, and as many publishes and requests as may wait for one do. */
  const full = (): boolean =>
    !worker && queue.filter((q) => q.msg.t === 'publish' || q.msg.t === 'request').length >= limit;

  const kill = (): void => {
    if (!worker) return;
    worker.terminate();
    worker = null;
    gen++;
    // Respond handlers can no longer reply to the dead bus: abort and forget
    // them. A responder already stopped is done (ADR 0030, decisions 7 to 9).
    responders.lost();
    // Calls the dead worker never answered. Publishes go to the next bus, in
    // order: a persistent topic answers one it already wrote by its id, and a
    // memory topic's log is gone, so nothing duplicates (ADR 0007, step 6).
    // Anything else (a drop) may or may not have happened, so it rejects.
    for (const [id, p] of results) {
      if (p.sentTo === undefined) continue;
      if (p.resend) {
        p.sentTo = undefined;
        queue.push({ msg: p.resend, transfer: [] });
        continue;
      }
      results.delete(id);
      p.resolve(unavailable('The bus restarted before answering'));
    }
  };

  const failForGood = (f: BusFailure): void => {
    kill();
    clearTimeout(spawnTimer);
    queue.length = 0;
    for (const [id, p] of results) {
      results.delete(id);
      p.resolve(unavailable(f.message));
    }
    o.events.failed(f);
    if ('code' in f) return;
    // Crash loop: isolates keep running, each on a port that rejects everything.
    for (const id of conns.keys()) {
      if (!hostSubs.has(id) && !responders.has(id) && id !== WATCH_CONNECTION_ID && !hubs.has(id))
        o.events.reattach(id);
    }
    // A hub's worker gets a port that rejects everything too.
    for (const h of hubs.values()) h.deliver(deadPort(), true);
    hostWatch.fail(unavailable(f.message));
  };

  const onMessage = (msg: BusToHost): void => {
    switch (msg.t) {
      case 'ready': {
        const first = !everReady;
        everReady = true;
        readyAt = performance.now();
        feed({ k: 'ready', at: readyAt });
        o.events.ready(first);
        if (msg.p.quarantined) o.events.recovered(msg.p.quarantined);
        if (msg.p.degraded) o.events.degraded(msg.p.degraded);
        if (msg.p.orphaned) o.events.orphaned(msg.p.orphaned.names, msg.p.orphaned.bytes);
        return;
      }
      case 'beat':
        feed({ k: 'beat', at: performance.now(), lagMs: msg.p.lagMs });
        return;
      case 'metrics':
        o.events.metrics(msg.p);
        return;
      case 'result': {
        const p = msg.re === undefined ? undefined : results.get(msg.re);
        if (!p || msg.re === undefined) return;
        results.delete(msg.re);
        p.resolve(msg.p);
        return;
      }
      case 'wake':
        o.events.wake(msg.p.isolateId, msg.p.topic);
        return;
      case 'seed':
        o.events.seed(msg.p);
        return;
      case 'error':
        if (msg.p.fatal && msg.p.code !== undefined) {
          // A contracts error: deterministic, so no restart (ADR 0003, decision 7).
          fatal = true;
          failForGood({ code: msg.p.code, message: msg.p.message });
          return;
        }
        if (msg.p.fatal) {
          feed({ k: 'error', at: performance.now(), fatal: true, message: msg.p.message });
          return;
        }
        console.error(`[isoloop] bus: ${msg.p.message}`);
        return;
      default: {
        const never: never = msg;
        return never;
      }
    }
  };

  const spawn = (): void => {
    if (destroyed || down()) return;
    let w: Worker;
    try {
      w = new Worker(o.workerUrl, { type: 'module', name: 'isoloop-bus' });
    } catch (err) {
      feed({
        k: 'spawnFailed',
        at: performance.now(),
        message: err instanceof Error ? err.message : String(err),
      });
      return;
    }
    worker = w;
    const mine = gen;
    w.addEventListener('message', (e: MessageEvent<unknown>) => {
      o.onControlMessage?.(e.data);
      if (worker === w && isBusToHost(e.data)) onMessage(e.data);
    });
    w.addEventListener('error', (e) => {
      e.preventDefault();
      if (worker === w)
        feed({ k: 'workerError', at: performance.now(), message: e.message || 'Unknown error' });
    });
    // A persisted record is the likely cause of crashing while loading, again.
    const safeMode = loadCrashes >= SAFE_MODE_AFTER;
    if (safeMode) loadCrashes = 0;
    readyAt = undefined;
    w.postMessage({
      v: 1,
      t: 'boot',
      p: {
        contractsUrl: o.contracts.url,
        topics,
        heartbeatMs: o.heartbeatMs,
        dev: o.dev,
        ...(safeMode ? { safeMode: true } : {}),
        ...(mine > 0 ? { restart: true } : {}),
        ...(o.delivery ? { delivery: o.delivery } : {}),
      },
    } satisfies HostToBus);
    // Respond connections first, so their subscribes are on the way before the
    // queue goes out and isolates reconnect (ADR 0030, decision 8).
    responders.rebind(mine);
    // A host request for one of them waits for its subscribe (decision 10).
    for (const q of queue.splice(0)) if (!responders.hold(q.msg)) send(q.msg, q.transfer);
    for (const p of results.values()) p.sentTo ??= mine;
    feed({ k: 'spawned', at: performance.now() });
    if (mine > 0) {
      restarts++;
      o.events.restart(sup.restarts);
    }
    for (const [id, t] of taps) if (t.gen < mine) bindTap(id);
    // Connections made to an older bus move to this one. The bus buffers
    // their publishes while it loads its contracts (ADR 0003, decision 8).
    for (const [id, c] of conns) {
      if (c.gen >= mine || responders.has(id)) continue;
      if (hostSubs.has(id)) hostSubs.rebind(id);
      else if (id === WATCH_CONNECTION_ID) hostWatch.rebind();
      else if (hubs.has(id)) bindHub(id, true);
      else o.events.reattach(id);
    }
  };

  const run = (effects: SupervisorEffect[]): void => {
    for (const fx of effects) {
      switch (fx.k) {
        case 'terminate':
          kill();
          break;
        case 'spawn':
          clearTimeout(spawnTimer);
          spawnTimer = setTimeout(() => {
            spawnTimer = undefined;
            if (sup.state === 'restarting') spawn();
          }, fx.afterMs);
          break;
        case 'emit':
          if (fx.event === 'isolate:crash') {
            const loading =
              readyAt === undefined || performance.now() - readyAt < SAFE_MODE_WINDOW_MS;
            loadCrashes = loading ? loadCrashes + 1 : 0;
            o.events.crash(fx.data.reason, fx.data.message);
          } else if (fx.event === 'isolate:failed')
            failForGood({ reason: fx.data.reason, message: fx.data.message });
          break;
        case 'shutdown':
        case 'suspend':
        case 'wake':
        case 'showBusy':
        case 'hideBusy':
        case 'showFallback':
        case 'hideFallback':
          break;
      }
    }
  };

  function feed(input: SupervisorInput): void {
    const out = step(sup, input, o.supervisor, o.hostLagMs?.() ?? 0);
    sup = out.s;
    run(out.effects);
  }

  const connect: BusController['connect'] = (isolateId, grants, opts = {}) => {
    if (down()) {
      conns.delete(isolateId);
      return deadPort();
    }
    return attach(isolateId, grants, opts);
  };

  /** Sends `attach` for a connection and returns the isolate's (or the hub's) end. */
  const attach = (
    isolateId: string,
    grants: Grants,
    opts: { reattach?: boolean; pool?: string; token?: string; hub?: true },
  ): MessagePort => {
    const { port1, port2 } = new MessageChannel();
    conns.set(isolateId, { grants, gen });
    const msg: HostToBus = {
      v: 1,
      t: 'attach',
      p: {
        isolateId,
        grants,
        port: port2,
        ...(opts.reattach ? { reattach: true } : {}),
        ...(opts.pool === undefined ? {} : { pool: opts.pool }),
        ...(opts.token === undefined ? {} : { token: opts.token }),
        ...(opts.hub ? { hub: true as const } : {}),
      },
    };
    send(msg, [port2]);
    return port1;
  };

  /** (Re)connects one pool hub and hands its worker the new end. */
  const bindHub = (id: string, reattach: boolean): void => {
    const h = hubs.get(id);
    if (!h) return;
    const port = down() ? deadPort() : attach(id, NO_GRANTS, { reattach, pool: h.pool, hub: true });
    h.deliver(port, reattach);
  };

  /** (Re)opens one tap on the current (or next) bus worker. */
  const bindTap = (id: number): void => {
    const t = taps.get(id);
    if (!t) return;
    t.port?.close();
    const { port1, port2 } = new MessageChannel();
    t.port = port1;
    t.gen = gen;
    port1.addEventListener('message', (e: MessageEvent<unknown>) => {
      if (taps.get(id)?.port !== port1 || !isBusToTap(e.data)) return;
      try {
        t.fn(e.data);
      } catch (err) {
        console.error('[isoloop] tap handler threw', err);
      }
    });
    port1.start();
    const p = {
      topics: [...t.spec.topics],
      port: port2,
      ...(t.spec.maxPerSec === undefined ? {} : { maxPerSec: t.spec.maxPerSec }),
    };
    send({ v: 1, t: 'tap', p }, [port2]);
  };

  const link: BusLink = {
    send,
    gen: () => gen,
    up: () => worker !== null,
    down,
    interrupts: () => interrupts,
    connect,
    end(id, silent = false) {
      if (conns.delete(id) && !silent && worker)
        send({ v: 1, t: 'detach', p: { isolateId: id, keepOffsets: false } });
    },
  };
  const hostSubs = createHostSubscriptions(link, o.commitIntervalMs);
  const responders = createResponders(link, o.commitIntervalMs);
  const hostWatch = createHostWatch(link, o);

  /** Ends a connection; `detach` on the controller, and a hub's end. */
  const detachConn: BusController['detach'] = (isolateId, opts = {}) => {
    if (!conns.delete(isolateId)) return;
    const i = queue.findIndex((q) => q.msg.t === 'attach' && q.msg.p.isolateId === isolateId);
    const p = {
      isolateId,
      keepOffsets: true,
      ...(opts.wake ? { wake: true } : {}),
      ...(opts.suspended ? { suspended: true } : {}),
    };
    if (i >= 0) {
      queue.splice(i, 1);
      if (opts.wake) send({ v: 1, t: 'detach', p });
    } else if (worker) send({ v: 1, t: 'detach', p });
  };

  spawn();

  return {
    connect,

    connectHub(pool, deliver) {
      const id = hubConnectionId(pool, ++hubSerial);
      hubs.set(id, { pool, deliver });
      bindHub(id, false);
      return () => {
        // A hub's detach is plain: its members' detaches carry their sleep (point 42).
        if (hubs.delete(id)) detachConn(id);
      };
    },

    detach(isolateId, opts = {}) {
      detachConn(isolateId, opts);
    },

    forget(isolateId) {
      if (worker && !conns.has(isolateId))
        send({ v: 1, t: 'detach', p: { isolateId, keepOffsets: true } });
    },

    publish(topic, key, value) {
      if (down()) return Promise.resolve(unavailable('The bus is down'));
      if (full()) return Promise.resolve(unavailable(tooManyCalls(limit)));
      const id = `h${++nextId}`;
      return new Promise((resolve) => {
        const p = key === undefined ? { topic, value } : { topic, key, value };
        const msg: HostToBus = { v: 1, t: 'publish', id, p: { ...p, epoch, seq: ++seq } };
        results.set(id, { resolve, sentTo: worker ? gen : undefined, resend: msg });
        send(msg);
      });
    },

    request(topic, key, value, { timeoutMs, via }) {
      if (down()) return { result: Promise.resolve(unavailable('The bus is down')), cancel() {} };
      if (full())
        return {
          result: Promise.resolve(unavailable(tooManyCalls(limit))),
          cancel() {},
        };
      const id = `h${++nextId}`;
      const p = {
        topic,
        value,
        timeoutMs,
        ...(key === undefined ? {} : { key }),
        ...(via === undefined ? {} : { via }),
      };
      const msg: HostToBus = { v: 1, t: 'request', id, p: { ...p, epoch, seq: ++seq } };
      const result = new Promise<CallResult>((resolve) => {
        results.set(id, { resolve, sentTo: worker ? gen : undefined, resend: msg });
        if (!responders.hold(msg)) send(msg);
      });
      return {
        result,
        cancel() {
          results.delete(id);
          const i = queue.findIndex((q) => q.msg === msg);
          if (i >= 0) queue.splice(i, 1);
          // Queued or re-sent, it may be held by a responder it met on a later bus.
          responders.unhold(msg);
        },
      };
    },

    drop(topic, force) {
      if (down()) return Promise.resolve(unavailable('The bus is down'));
      const id = `h${++nextId}`;
      return new Promise((resolve) => {
        results.set(id, { resolve, sentTo: worker ? gen : undefined });
        send({ v: 1, t: 'drop', id, p: { topic, force } });
      });
    },

    tap(spec, fn) {
      const id = ++nextId;
      taps.set(id, { spec, fn, port: null, gen });
      if (!down()) bindTap(id);
      return () => {
        const t = taps.get(id);
        if (!t) return;
        taps.delete(id);
        t.port?.postMessage({ v: 1, t: 'close', p: {} });
        t.port?.close();
      };
    },

    read(topic, last) {
      if (down()) return Promise.resolve(unavailable('The bus is down'));
      const id = `h${++nextId}`;
      return new Promise((resolve) => {
        results.set(id, { resolve, sentTo: worker ? gen : undefined });
        send({ v: 1, t: 'read', id, p: { topic, last } });
      });
    },

    get restarts() {
      return restarts;
    },

    subscribe(sub) {
      const id = `${HOST_CONNECTION_PREFIX}host:${++nextId}`;
      return hostSubs.add(id, sub);
    },

    respond(topic, handler) {
      const id = `${HOST_CONNECTION_PREFIX}host:${++nextId}`;
      return responders.add(id, topic, handler);
    },

    watch(topic, onView, opts) {
      return hostWatch.watch(topic, onView, opts);
    },

    feed,

    get state() {
      return fatal ? 'failed' : sup.state;
    },

    flush() {
      if (worker && !down()) worker.postMessage({ v: 1, t: 'flush', p: {} } satisfies HostToBus);
    },

    crash() {
      if (worker)
        feed({
          k: 'workerError',
          at: performance.now(),
          message: 'Crashed on purpose (test hook)',
        });
    },

    interrupt() {
      interrupts++;
    },

    destroy() {
      interrupts++;
      destroyed = true;
      clearTimeout(spawnTimer);
      hostSubs.destroy();
      responders.destroy();
      hostWatch.destroy();
      for (const t of taps.values()) t.port?.close();
      taps.clear();
      worker?.terminate();
      worker = null;
    },
  };
}

// Below the controller so the line numbers the diagrams cite stay put.
const tooManyCalls = (limit: number): string =>
  `Too many bus calls waiting for an answer (limit ${limit.toLocaleString('en-US')}): await publishes or keep fewer in flight`;
