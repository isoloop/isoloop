/* The host's own calls on the bus (publishes, requests, drops and reads), until each is answered. */
import { notEncodable, type CallResult, type HostToBus } from '@isoloop/protocol';
import { unavailable, type BusController, type BusLink } from './controller-types';

type PendingPublish = {
  resolve: (r: CallResult) => void;
  sentTo: number | undefined;
  /** A `kernel.publish`, sent again if the bus dies before answering it (ADR 0007, step 6). */
  resend?: HostToBus;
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
  /** The bus died, and none runs: what `send` gets now waits for the next one. */
  lost(): void;
  /** Every call that waited has gone to bus `gen`. */
  sent(gen: number): void;
  /** The bus is down for good: every call fails with `message`. */
  fail(message: string): void;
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
        results.set(id, { resolve, sentTo: link.up() ? link.gen() : undefined, resend: msg });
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
        results.set(id, { resolve, sentTo: link.up() ? link.gen() : undefined, resend: msg });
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
        results.set(id, { resolve, sentTo: link.up() ? link.gen() : undefined });
        link.send({ v: 1, t: 'drop', id, p: { topic, force } });
      });
    },

    read(topic, last) {
      if (link.down()) return Promise.resolve(unavailable('The bus is down'));
      const id = `h${nextId()}`;
      return new Promise((resolve) => {
        results.set(id, { resolve, sentTo: link.up() ? link.gen() : undefined });
        link.send({ v: 1, t: 'read', id, p: { topic, last } });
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

    lost() {
      // Calls the dead worker never answered. Publishes go to the next bus, in
      // order: a persistent topic answers one it already wrote by its id, and a
      // memory topic's log is gone, so nothing duplicates (ADR 0007, step 6).
      // Anything else (a drop) may or may not have happened, so it rejects.
      for (const [id, p] of results) {
        if (p.sentTo === undefined) continue;
        if (p.resend) {
          p.sentTo = undefined;
          link.send(p.resend);
          continue;
        }
        results.delete(id);
        p.resolve(unavailable('The bus restarted before answering'));
      }
    },

    sent(gen) {
      for (const p of results.values()) p.sentTo ??= gen;
    },

    fail(message) {
      for (const [id, p] of results) {
        results.delete(id);
        p.resolve(unavailable(message));
      }
    },
  };
}
