/*
 * A watch-only bus connection (ADR 0023, points 22 and 47): the pieces of a
 * connection that carries watches and nothing else, shared by the host's own
 * bus connection and a pool's hub.
 *
 * - Calls get an id of their own, and their `result` finds them again.
 * - The connection has no subscriptions, so its `seen` goes on a `commits`
 *   of its own: at once after a burst, otherwise within one commit interval
 *   (the burst rule of point 22). Taking the `seen` pending empties it, so a
 *   timer that fires after a `commits` went out sends nothing.
 */
import type { CallResult } from '../errors/errors';
import type { BusToIsolate, IsolateToBus } from '../messages/bus';
import { createWatches, type WatchMember, type WatchMemberHooks, type Watches } from './watches';

/** The end of a bus port a watch connection writes to. @internal */
export type WatchPort = { postMessage(msg: IsolateToBus): void };

/** What a watch connection needs from its owner. @internal */
export type WatchConnectionOptions = {
  /** `KernelConfig.bus.commitIntervalMs`. */
  intervalMs: number;
  now: () => number;
  /** An error, with the pool member it belongs to (a hub only). */
  onError: (err: unknown, member?: WatchMember) => void;
  /** A view counts as a delivery for the idle report, per member on a hub (point 41). */
  delivered: (member?: WatchMember) => void;
  /** A pool hub's hooks for its members (points 36 to 43). Default: none. */
  members?: WatchMemberHooks;
  /** True while there's no bus to call: calls then fail at once. Default: never. */
  isDown?: () => boolean;
  /** Prefix of the call ids. Default `w`. */
  idPrefix?: string;
  /** The dev freeze of point 40, passed on to the watches. */
  freeze?: (value: unknown) => void;
};

/** A watch connection: the watches and the port they talk through. @internal */
export type WatchConnection = {
  watches: Watches;
  /** The port to use from now on; `null` for none. Calls waiting on the old one are dropped. */
  bind(port: WatchPort | null): void;
  /** Sends a message on the port; dropped while there's none. */
  send(msg: IsolateToBus): void;
  /** Sends a call and resolves with its `result`; fails at once while the bus is down. */
  call(msg: IsolateToBus): Promise<CallResult>;
  /** Feeds a message from the bus: a `view` or the `result` of a call. */
  receive(msg: BusToIsolate): void;
  /** Settles every call waiting for its `result` with this failure. */
  failCalls(result: CallResult): void;
  /** Sends a `commits` with only the `seen` pending, now. Nothing pending, nothing sent. */
  flushSeen(): void;
  /** Stops the `seen` timer and lets go of the port. */
  dispose(): void;
};

const BUS_DOWN: CallResult = {
  ok: false,
  error: { code: 'bus_unavailable', message: 'The bus is down' },
};

/** Makes a watch connection: the watches, call ids and the `seen` timer. @internal */
export function createWatchConnection(o: WatchConnectionOptions): WatchConnection {
  const prefix = o.idPrefix ?? 'w';
  let port: WatchPort | null = null;
  let nextId = 0;
  let seenTimer: ReturnType<typeof setTimeout> | undefined;
  /** Calls on the current port waiting for their `result`. */
  const calls = new Map<string, (r: CallResult) => void>();

  const stopTimer = (): void => {
    clearTimeout(seenTimer);
    seenTimer = undefined;
  };

  const flushSeen = (): void => {
    stopTimer();
    const seen = watches.takeSeen();
    if (seen.length > 0) port?.postMessage({ v: 1, t: 'commits', p: { offsets: [], seen } });
  };

  // Dropped while there's no port.
  const send = (msg: IsolateToBus): void => {
    port?.postMessage(msg);
  };

  const call = (msg: IsolateToBus): Promise<CallResult> => {
    const p = port;
    if (!p || o.isDown?.()) return Promise.resolve(BUS_DOWN);
    const id = `${prefix}${++nextId}`;
    return new Promise((settle) => {
      calls.set(id, settle);
      p.postMessage({ ...msg, id });
    });
  };

  const watches = createWatches({
    send,
    call,
    now: o.now,
    onError: o.onError,
    intervalMs: o.intervalMs,
    flushNow: flushSeen,
    flushSoon: () => {
      if (o.intervalMs === 0) {
        queueMicrotask(flushSeen);
        return;
      }
      seenTimer ??= setTimeout(flushSeen, o.intervalMs);
    },
    delivered: o.delivered,
    ...(o.freeze ? { freeze: o.freeze } : {}),
    ...(o.members ? { members: o.members } : {}),
  });

  return {
    watches,
    send,
    call,
    bind(next) {
      port = next;
      // Calls sent on the old port have no answer coming. A watch sent there
      // is sent again by `reattach`, so its refusal (if any) is reported once.
      calls.clear();
      stopTimer();
    },
    receive(msg) {
      if (msg.t === 'view') {
        watches.receive(msg);
      } else if (msg.t === 'result' && msg.re !== undefined) {
        const settle = calls.get(msg.re);
        calls.delete(msg.re);
        settle?.(msg.p);
      }
    },
    failCalls(result) {
      const waiting = [...calls.values()];
      calls.clear();
      for (const settle of waiting) settle(result);
    },
    flushSeen,
    dispose() {
      stopTimer();
      port = null;
      calls.clear();
    },
  };
}
