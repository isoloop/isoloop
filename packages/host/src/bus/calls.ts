/* The host's own calls on the bus (publishes, requests, drops and reads), until each is answered. */
import { notEncodable, type CallResult, type HostToBus } from '@isoloop/protocol';
import { unavailable, type BusController, type BusLink } from './controller-types';
import type { OpenCall } from './recovery';

type PendingPublish = {
  resolve: (r: CallResult) => void;
  msg: HostToBus;
  /** A publish or a request, sent again if the bus dies before answering it (ADR 0007, step 6). */
  resend: boolean;
  /** The generation it was made in. */
  gen: number;
};

/** A random epoch for the host's publish ids: one per page load (controller). */
const randomEpoch = (): number => crypto.getRandomValues(new Uint32Array(1))[0] ?? 0;

const tooManyCalls = (limit: number): string =>
  `Too many bus calls waiting for an answer (limit ${limit.toLocaleString('en-US')}): await publishes or keep fewer in flight`;

/** Where a call can wait besides: the controller's queue, and a responder that holds it. */
export type CallQueue = {
  /** How many publishes and requests wait for a bus worker. */
  queued: () => number;
  /** Takes a message out of the queue. */
  unqueue: (msg: HostToBus) => void;
  /** Holds a request for a responder still subscribing; `false` when there's none. */
  hold: (msg: HostToBus) => boolean;
  /** Drops a held request. */
  unhold: (msg: HostToBus) => void;
};

export type Calls = Pick<BusController, 'publish' | 'request' | 'drop' | 'read'> & {
  /** The bus answered the call with id `re`. */
  settle(re: string | undefined, r: CallResult): void;
  /** The value of the call with this id can't be copied: it rejects, and is forgotten. */
  refuse(id: string, err: unknown): void;
  /** Every call without an answer, in the order they were made. */
  open(): OpenCall<{ msg: HostToBus; transfer: Transferable[] }>[];
  /** Fails the calls with `ids`, or every call. */
  fail(message: string, ids?: Iterable<string>): void;
};

export function createCalls(
  link: BusLink,
  waiting: CallQueue,
  limit: number,
  nextId: () => number,
): Calls {
  const results = new Map<string, PendingPublish>();
  /** The host's publish ids (ADR 0007, step 6): its instance, and a counter. */
  const epoch = randomEpoch();
  let seq = 0;

  /** No bus runs, and as many publishes and requests as may wait for one do. */
  const full = (): boolean => !link.up() && waiting.queued() >= limit;

  return {
    publish(topic, key, value) {
      if (link.down()) return Promise.resolve(unavailable('The bus is down'));
      if (full()) return Promise.resolve(unavailable(tooManyCalls(limit)));
      const id = `h${nextId()}`;
      return new Promise((resolve) => {
        const p = key === undefined ? { topic, value } : { topic, key, value };
        const msg: HostToBus = { v: 1, t: 'publish', id, p: { ...p, epoch, seq: ++seq } };
        results.set(id, { resolve, msg, resend: true, gen: link.gen() });
        link.send(msg);
      });
    },

    request(topic, key, value, { timeoutMs, via }) {
      if (link.down())
        return { result: Promise.resolve(unavailable('The bus is down')), cancel() {} };
      if (full())
        return {
          result: Promise.resolve(unavailable(tooManyCalls(limit))),
          cancel() {},
        };
      const id = `h${nextId()}`;
      const p = {
        topic,
        value,
        timeoutMs,
        ...(key === undefined ? {} : { key }),
        ...(via === undefined ? {} : { via }),
      };
      const msg: HostToBus = { v: 1, t: 'request', id, p: { ...p, epoch, seq: ++seq } };
      const result = new Promise<CallResult>((resolve) => {
        results.set(id, { resolve, msg, resend: true, gen: link.gen() });
        if (!waiting.hold(msg)) link.send(msg);
      });
      return {
        result,
        cancel() {
          results.delete(id);
          waiting.unqueue(msg);
          // Queued or re-sent, it may be held by a responder it met on a later bus.
          waiting.unhold(msg);
        },
      };
    },

    drop(topic, force) {
      if (link.down()) return Promise.resolve(unavailable('The bus is down'));
      const id = `h${nextId()}`;
      return new Promise((resolve) => {
        const msg: HostToBus = { v: 1, t: 'drop', id, p: { topic, force } };
        results.set(id, { resolve, msg, resend: false, gen: link.gen() });
        link.send(msg);
      });
    },

    read(topic, last) {
      if (link.down()) return Promise.resolve(unavailable('The bus is down'));
      const id = `h${nextId()}`;
      return new Promise((resolve) => {
        const msg: HostToBus = { v: 1, t: 'read', id, p: { topic, last } };
        results.set(id, { resolve, msg, resend: false, gen: link.gen() });
        link.send(msg);
      });
    },

    settle(re, r) {
      const p = re === undefined ? undefined : results.get(re);
      if (!p || re === undefined) return;
      results.delete(re);
      p.resolve(r);
    },

    refuse(id, err) {
      // No entry: a getter ended the bus, which queued the call again after it rejected.
      const call = results.get(id);
      results.delete(id);
      call?.resolve(notEncodable(err));
    },

    open: () =>
      [...results].map(([id, { msg, resend, gen }]) => ({
        id,
        q: { msg, transfer: [] },
        resend,
        gen,
      })),

    fail(message, ids = results.keys()) {
      for (const id of ids) {
        const p = results.get(id);
        results.delete(id);
        p?.resolve(unavailable(message));
      }
    },
  };
}
