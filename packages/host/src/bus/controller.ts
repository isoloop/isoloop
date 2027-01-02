/*
 * The bus controller (design §1, ADR 0005, ADR 0007). Starts the bus worker
 * before any isolate, gives each isolate a MessageChannel end wired to the
 * bus (`attach`), carries `kernel.publish` / `kernel.subscribe` /
 * `kernel.watch`, and supervises the bus with the same state machine as
 * isolates: on a crash it starts a new bus worker and asks the kernel to
 * `reattach` every connected isolate instead of restarting it. What follows a
 * start, a crash and a final failure, and in which order, is decided in
 * `recovery.ts`; the worker, its timer and the list of connections are here.
 * The host's own connections are in `host-subscriptions.ts`, `responders.ts`
 * and `host-watch.ts`, its calls in `calls.ts`, pool hubs in `hubs.ts` and
 * the inspection taps in `taps.ts`.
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
  deadPort,
  HOST_CONNECTION_PREFIX,
  unavailable,
  type BusController,
  type BusControllerOptions,
  type BusLink,
} from './controller-types';
import { createCalls } from './calls';
import { createHostSubscriptions } from './host-subscriptions';
import { createHostWatch, WATCH_CONNECTION_ID } from './host-watch';
import { createHubs } from './hubs';
import {
  initialRecovery,
  isDown,
  recoveryStep,
  type RecoveryEffect,
  type RecoveryInput,
} from './recovery';
import { createResponders } from './responders';
import { createTaps } from './taps';

/** A message for the bus worker, with its transfers. */
type Outgoing = { msg: HostToBus; transfer: Transferable[] };

export function createBusController(o: BusControllerOptions): BusController {
  const topics = o.contracts.list.topics.map(topicConfigOf);
  let bus = initialRecovery<Outgoing>(performance.now());
  let worker: Worker | null = null;
  let destroyed = false;
  /** Counts `interrupt()` calls: a delivery stops when it changes under it. */
  let interrupts = 0;
  let spawnTimer: ReturnType<typeof setTimeout> | undefined;
  /** Every connection, by id, with the generation of the bus it was made to. */
  const conns = new Map<string, number>();
  let nextId = 0;

  /**
   * Sends to the bus worker, or queues while none runs. A call whose value
   * can't be copied (a function, a getter that throws...) rejects here and is
   * forgotten, so that it stops neither the messages behind it nor a restart.
   */
  const send = (msg: HostToBus, transfer: Transferable[] = []): void => {
    if (!worker) {
      feed({ k: 'queue', q: { msg, transfer } });
      return;
    }
    try {
      worker.postMessage(msg, transfer);
    } catch (err) {
      if (msg.id === undefined) throw err;
      calls.refuse(msg.id, err);
    }
  };

  /** No bus runs, and none will. */
  const down = (): boolean => destroyed || isDown(bus);

  const onMessage = (msg: BusToHost): void => {
    switch (msg.t) {
      case 'ready': {
        const first = !bus.everReady;
        feed({ k: 'ready', at: performance.now() });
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
          feed({ k: 'fatal', failure: { code: msg.p.code, message: msg.p.message } });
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
    if (down()) return;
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
    w.addEventListener('message', (e: MessageEvent<unknown>) => {
      o.onControlMessage?.(e.data);
      if (worker === w && isBusToHost(e.data)) onMessage(e.data);
    });
    w.addEventListener('error', (e) => {
      e.preventDefault();
      if (worker === w)
        feed({ k: 'workerError', at: performance.now(), message: e.message || 'Unknown error' });
    });
    feed({ k: 'started' });
  };

  const run = (fx: RecoveryEffect<Outgoing>): void => {
    switch (fx.k) {
      case 'terminate':
        worker?.terminate();
        worker = null;
        // Respond handlers can no longer reply to the dead bus: abort and forget
        // them. A responder already stopped is done (ADR 0030, decisions 7 to 9).
        responders.lost();
        feed({ k: 'lost', calls: calls.open() });
        return;
      case 'spawn':
        clearTimeout(spawnTimer);
        spawnTimer = setTimeout(() => {
          spawnTimer = undefined;
          if (bus.sup.state === 'restarting') spawn();
        }, fx.afterMs);
        return;
      case 'reject':
        calls.fail('The bus restarted before answering', fx.ids);
        return;
      case 'crash':
        o.events.crash(fx.reason, fx.message);
        return;
      case 'failed':
        clearTimeout(spawnTimer);
        calls.fail(fx.failure.message);
        o.events.failed(fx.failure);
        return;
      case 'deadEnds':
        for (const id of conns.keys()) {
          if (
            !hostSubs.has(id) &&
            !responders.has(id) &&
            id !== WATCH_CONNECTION_ID &&
            !hubs.has(id)
          )
            o.events.reattach(id);
        }
        hubs.fail();
        hostWatch.fail(unavailable(fx.message));
        return;
      case 'watchFailed':
        hostWatch.fail(unavailable(fx.message));
        return;
      case 'boot':
        worker?.postMessage({
          v: 1,
          t: 'boot',
          p: {
            contractsUrl: o.contracts.url,
            topics,
            heartbeatMs: o.heartbeatMs,
            dev: o.dev,
            ...(fx.safeMode ? { safeMode: true } : {}),
            ...(fx.restart ? { restart: true } : {}),
            ...(o.delivery ? { delivery: o.delivery } : {}),
          },
        } satisfies HostToBus);
        feed({ k: 'booted' });
        return;
      case 'responders':
        responders.rebind(fx.gen);
        return;
      case 'send':
        // A host request for a responder waits for its subscribe (ADR 0030, decision 10).
        for (const q of fx.items) if (!responders.hold(q.msg)) send(q.msg, q.transfer);
        feed({ k: 'spawned', at: performance.now() });
        return;
      case 'restart':
        o.events.restart(fx.restarts);
        return;
      case 'taps':
        taps.rebind(fx.gen);
        return;
      case 'reconnect':
        for (const [id, gen] of conns) {
          if (gen >= fx.gen || responders.has(id)) continue;
          if (hostSubs.has(id)) hostSubs.rebind(id);
          else if (id === WATCH_CONNECTION_ID) hostWatch.rebind();
          else if (hubs.has(id)) hubs.rebind(id);
          else o.events.reattach(id);
        }
        return;
    }
  };

  function feed(input: RecoveryInput<Outgoing>): void {
    const out = recoveryStep(bus, input, o.supervisor, o.hostLagMs?.() ?? 0);
    bus = out.s;
    for (const fx of out.effects) run(fx);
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
    conns.set(isolateId, bus.gen);
    const msg: HostToBus = {
      v: 1,
      t: 'attach',
      p: {
        isolateId,
        // Copied while it waits for a worker: what can't be fails here, not as the next bus starts.
        grants: worker ? grants : structuredClone(grants),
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

  /** Takes a connection that waits for a bus worker out of the queue; `false` when it doesn't wait. */
  const unqueueAttach = (isolateId: string): boolean => {
    const q = bus.queue.find((x) => x.msg.t === 'attach' && x.msg.p.isolateId === isolateId);
    if (q) feed({ k: 'unqueue', q });
    return q !== undefined;
  };

  const link: BusLink = {
    send,
    gen: () => bus.gen,
    up: () => worker !== null,
    down,
    interrupts: () => interrupts,
    connect,
    end(id, silent = false) {
      if (!conns.delete(id) || unqueueAttach(id) || silent || !worker) return;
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
      queued: () => bus.queue.filter((q) => q.msg.t === 'publish' || q.msg.t === 'request').length,
      unqueue(msg) {
        const q = bus.queue.find((x) => x.msg === msg);
        if (q) feed({ k: 'unqueue', q });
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
    const p = {
      isolateId,
      keepOffsets: true,
      ...(opts.wake ? { wake: true } : {}),
      ...(opts.suspended ? { suspended: true } : {}),
    };
    if (unqueueAttach(isolateId) ? opts.wake : worker) send({ v: 1, t: 'detach', p });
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
      return bus.restarts;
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
      return bus.fatal ? 'failed' : bus.sup.state;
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
      feed({ k: 'destroyed' });
      calls.fail('The kernel was destroyed before the bus answered');
    },
  };
}
