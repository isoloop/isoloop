/*
 * The bus controller (design §1, ADR 0005, ADR 0007). Starts the bus worker
 * before any isolate, gives each isolate a MessageChannel end wired to the
 * bus (`attach`), carries `kernel.publish` / `kernel.subscribe` /
 * `kernel.watch`, and
 * supervises the bus with the same state machine as isolates: on a crash it
 * starts a new bus worker and asks the kernel to `reattach` every connected
 * isolate instead of restarting it. The host's own connections are in
 * `host-subscriptions.ts`, `responders.ts` and `host-watch.ts`, its calls in
 * `calls.ts`, pool hubs in `hubs.ts` and the inspection taps in `taps.ts`.
 *
 * Contract errors (ADR 0003, decision 7) are fatal and never retried.
 */
import {
  topicConfigOf,
  type BusToHost,
  type Grants,
  type HostToBus,
  isBusToHost,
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
} from './controller-types';
import { createCalls } from './calls';
import { createHostSubscriptions } from './host-subscriptions';
import { createHostWatch, WATCH_CONNECTION_ID } from './host-watch';
import { createHubs } from './hubs';
import { createResponders } from './responders';
import { createTaps } from './taps';

type Conn = { grants: Grants; gen: number };

/** A crash this soon after `ready` still counts as one while loading (ADR 0007, decision 5). */
export const SAFE_MODE_WINDOW_MS = 2000;
/** Crashes while loading, in a row, before the next bus boots in safe mode. */
const SAFE_MODE_AFTER = 2;

export function createBusController(o: BusControllerOptions): BusController {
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
  let nextId = 0;
  /** Bus workers started after a crash, for the inspection feed. */
  let restarts = 0;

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
      calls.refuse(msg.id, err);
    }
  };

  const down = (): boolean => fatal || sup.state === 'failed';

  const kill = (): void => {
    if (!worker) return;
    worker.terminate();
    worker = null;
    gen++;
    // Respond handlers can no longer reply to the dead bus: abort and forget
    // them. A responder already stopped is done (ADR 0030, decisions 7 to 9).
    responders.lost();
    calls.lost();
  };

  const failForGood = (f: BusFailure): void => {
    kill();
    clearTimeout(spawnTimer);
    queue.length = 0;
    calls.fail(f.message);
    o.events.failed(f);
    if ('code' in f) return;
    // Crash loop: isolates keep running, each on a port that rejects everything.
    for (const id of conns.keys()) {
      if (!hostSubs.has(id) && !responders.has(id) && id !== WATCH_CONNECTION_ID && !hubs.has(id))
        o.events.reattach(id);
    }
    hubs.fail();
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
      case 'result':
        calls.settle(msg.re, msg.p);
        return;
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
    calls.sent(mine);
    feed({ k: 'spawned', at: performance.now() });
    if (mine > 0) {
      restarts++;
      o.events.restart(sup.restarts);
    }
    taps.rebind(mine);
    // Connections made to an older bus move to this one. The bus buffers
    // their publishes while it loads its contracts (ADR 0003, decision 8).
    for (const [id, c] of conns) {
      if (c.gen >= mine || responders.has(id)) continue;
      if (hostSubs.has(id)) hostSubs.rebind(id);
      else if (id === WATCH_CONNECTION_ID) hostWatch.rebind();
      else if (hubs.has(id)) hubs.rebind(id);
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
  const taps = createTaps(link);
  const calls = createCalls(
    link,
    {
      queued: () => queue.filter((q) => q.msg.t === 'publish' || q.msg.t === 'request').length,
      unqueue(msg) {
        const i = queue.findIndex((q) => q.msg === msg);
        if (i >= 0) queue.splice(i, 1);
      },
      hold: (msg) => responders.hold(msg),
      unhold: (msg) => {
        responders.unhold(msg);
      },
    },
    o.inboxLimit ?? 1000,
    () => ++nextId,
  );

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

  const hubs = createHubs(link, attach, detachConn);

  spawn();

  return {
    connect,

    connectHub: hubs.add,

    detach(isolateId, opts = {}) {
      detachConn(isolateId, opts);
    },

    forget(isolateId) {
      if (worker && !conns.has(isolateId))
        send({ v: 1, t: 'detach', p: { isolateId, keepOffsets: true } });
    },

    publish: calls.publish,
    request: calls.request,
    drop: calls.drop,
    read: calls.read,

    tap: (spec, fn) => taps.add(++nextId, spec, fn),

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
      taps.destroy();
      worker?.terminate();
      worker = null;
    },
  };
}
