/* The host's own subscriptions (`kernel.subscribe`), each on a bus connection of its own. */
import { createCommitter, isBusToIsolate, type Committer } from '@isoloop/protocol';
import type { BusLink, HostSubscription } from './controller-types';

type Entry = {
  sub: HostSubscription;
  port: MessagePort | null;
  committer: Committer | null;
  /** Generation of the bus its `port` is attached to. */
  gen: number;
  /** Whether a bus took its subscribe: `false` when refused, unset until an answer is seen. */
  taken?: boolean;
};

export type HostSubscriptions = {
  has(id: string): boolean;
  add(id: string, sub: HostSubscription): () => void;
  /** Moves one subscription to the current bus. */
  rebind(id: string): void;
  destroy(): void;
};

export function createHostSubscriptions(
  link: BusLink,
  commitIntervalMs: number | undefined,
): HostSubscriptions {
  /** The host's own subscriptions, each on its own connection. */
  const subs = new Map<string, Entry>();

  /** (Re)connects one host subscription and sends its subscribe. */
  const bindHost = (id: string, sub: HostSubscription, reattach: boolean): void => {
    const entry = subs.get(id);
    if (!entry) return;
    entry.port?.close();
    entry.committer?.dispose();
    const port = link.connect(id, { publish: [], subscribe: ['*'] }, { reattach });
    // One `commits` per host port per commit interval, earlier at half the
    // credit (ADR 0016, decision 1, point 4).
    const committer = createCommitter({
      send: (offsets) => {
        port.postMessage({ v: 1, t: 'commits', p: { offsets } });
      },
      ...(commitIntervalMs === undefined ? {} : { intervalMs: commitIntervalMs }),
    });
    // Offsets settled on the old port go first on the new one (decision 1, point 2).
    const carried = entry.committer?.pending();
    // Their delivery seq belonged to the old connection, which numbered its
    // own; 0 claims no delivery on this one (ADR 0016, point 13).
    if (carried)
      for (const [topic, { offset }] of carried) committer.settle(topic, { offset, seq: 0 }, 0);
    committer.flush();
    entry.port = port;
    entry.committer = committer;
    entry.gen = link.gen();
    port.addEventListener('message', (e: MessageEvent<unknown>) => {
      const msg = e.data;
      if (!isBusToIsolate(msg)) return;
      if (msg.t === 'result') entry.taken ||= msg.p.ok;
      if (msg.t !== 'deliver') return;
      const at = link.interrupts();
      /**
       * This delivery still hands out records: the subscription not ended,
       * rebound or destroyed, its bus not dead (a dead bus raises `gen`), and
       * the kernel's destroy not begun since the delivery started.
       */
      const open = (): boolean =>
        subs.get(id) === entry &&
        entry.port === port &&
        entry.gen === link.gen() &&
        link.interrupts() === at;
      for (const r of msg.p.records) {
        // Checked before each record: a callback may unsubscribe, destroy the
        // controller or the kernel, or crash the bus (which bumps `gen`), and
        // then none of the records after it in this delivery reach `fn`.
        if (!open()) return;
        try {
          sub.fn(r);
        } catch (err) {
          console.error('[isoloop] kernel.subscribe handler threw', err);
        }
      }
      // Every record reached `fn`: the whole delivery is settled at once, its
      // last offset and its seq, unless the last callback ended the
      // connection as above (its committer is then disposed or its bus gone).
      const last = msg.p.records.at(-1);
      if (last && open())
        committer.settle(sub.topic, { offset: last.offset, seq: msg.p.seq }, msg.p.records.length);
    });
    port.start();
    // Sent to an earlier bus and no answer seen: it may have been taken, so it
    // gets the choice that never starts later (ADR 0007, step 3).
    const resent = entry.taken ?? (reattach && sub.from !== 'earliest');
    const p = { topic: sub.topic, from: sub.from, resent };
    port.postMessage({ v: 1, t: 'subscribe', id: 'subscribe', p });
  };

  return {
    has: (id) => subs.has(id),
    add(id, sub) {
      subs.set(id, { sub, port: null, committer: null, gen: link.gen() });
      if (!link.down()) bindHost(id, sub, false);
      return () => {
        const entry = subs.get(id);
        subs.delete(id);
        entry?.committer?.flush();
        entry?.committer?.dispose();
        entry?.port?.close();
        link.end(id);
      };
    },
    rebind(id) {
      const entry = subs.get(id);
      if (entry) bindHost(id, entry.sub, true);
    },

    destroy() {
      for (const h of subs.values()) {
        h.committer?.dispose();
        h.port?.close();
      }
      subs.clear();
    },
  };
}
