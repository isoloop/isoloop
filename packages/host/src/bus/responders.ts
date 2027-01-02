/* `kernel.respond` (ADR 0030): one bus connection per responder, its running handlers and their replies. */
import {
  createCommitter,
  deliveryPoints,
  isBusToIsolate,
  type BusRecord,
  type Committer,
  type ErrorCode,
  type HostToBus,
} from '@isoloop/protocol';
import type { BusLink } from './controller-types';
import { createRunning, type Running } from './respond';

/** One handler run of a `kernel.respond` connection. */
type RespondRun = { ac: AbortController };

/** A `kernel.respond` connection (ADR 0030). */
type Responder = {
  id: string;
  topic: string;
  handler: (r: BusRecord, signal: AbortSignal) => unknown;
  port: MessagePort | null;
  committer: Committer | null;
  /** Requests delivered on `port` and not yet covered by a commit. */
  running: Running;
  /** The highest offset delivered on `port`, `-1` for none. */
  highest: number;
  /** Handlers running for requests the live bus delivered. */
  runs: Set<RespondRun>;
  /**
   * Ids of the replies sent on `port` that the bus hasn't answered yet. A
   * stopped responder waits for them, so its `detach`, sent on the control
   * port, can't reach the bus before a reply sent on this one.
   */
  replies: Set<string>;
  /** `off()` was called: it detaches once `runs` and `replies` are empty. */
  stopped: boolean;
  /** Generation of the bus it's bound to; `-1` before its first bind. */
  gen: number;
  /** The id of its `subscribe` while the bus hasn't confirmed it. */
  subscribing: string | undefined;
  /**
   * The host's requests on `topic` waiting while `subscribing`: sent once
   * the subscription is in place, since they'd otherwise reach the bus on
   * the control port before the subscribe on this one.
   */
  held: HostToBus[];
};

/** Refusals of a respond reply that aren't the handler's fault: another reply won, or the request is gone. */
const QUIET_REPLY_ERRORS: ReadonlySet<ErrorCode> = new Set(['already_replied', 'timeout']);

export type Responders = {
  has(id: string): boolean;
  add(id: string, topic: string, handler: Responder['handler']): () => void;
  /**
   * Holds a host request for the respond connection on its topic whose
   * subscribe the bus hasn't answered yet (ADR 0030, decision 10). Returns
   * `false` when there's none, or for any other message: send it now.
   */
  hold(msg: HostToBus): boolean;
  /** Drops a held request. */
  unhold(msg: HostToBus): void;
  /** The bus died: its handlers can no longer reply. */
  lost(): void;
  /** Moves every responder of an older bus to bus `gen`. */
  rebind(gen: number): void;
  destroy(): void;
};

/** One handler run is done: commits up to the oldest one still running. */
const settleRun = (r: Responder, token: number): void => {
  const moved = r.running.settle(token);
  if (moved) r.committer?.settle(r.topic, moved.point, moved.records);
};

export function createResponders(link: BusLink, commitIntervalMs: number | undefined): Responders {
  /** `kernel.respond` connections by id, bound to a new bus before anything else. */
  const responders = new Map<string, Responder>();
  /** Ids for the respond connections' `subscribe` and `reply` messages. */
  let replyIds = 0;

  /**
   * (Re)connects one respond connection and subscribes it from `latest`
   * (ADR 0030, decisions 3, 6 and 8). Offsets settled on the old port and
   * not yet sent are dropped: those requests may be delivered again, and
   * their handlers run again.
   */
  const bindRespond = (id: string, reattach: boolean): void => {
    const r = responders.get(id);
    if (!r) return;
    r.port?.close();
    r.committer?.dispose();
    const port = link.connect(id, { publish: [], subscribe: [r.topic] }, { reattach });
    const committer = createCommitter({
      send: (offsets) => {
        port.postMessage({ v: 1, t: 'commits', p: { offsets } });
      },
      ...(commitIntervalMs === undefined ? {} : { intervalMs: commitIntervalMs }),
    });
    r.port = port;
    r.committer = committer;
    r.gen = link.gen();
    r.running = createRunning();
    r.highest = -1;
    r.replies.clear();
    port.addEventListener('message', (e: MessageEvent<unknown>) => {
      const msg = e.data;
      if (r.port !== port || !isBusToIsolate(msg)) return;
      if (msg.t === 'result' && msg.re !== undefined && msg.re === r.subscribing) {
        r.subscribing = undefined;
        if (!msg.p.ok)
          console.error(
            `[isoloop] kernel.respond could not subscribe to ${r.topic}: ${msg.p.error.message}`,
          );
        for (const held of r.held.splice(0)) link.send(held);
        return;
      }
      if (msg.t === 'result') {
        if (!msg.p.ok && !QUIET_REPLY_ERRORS.has(msg.p.error.code))
          console.error(
            `[isoloop] kernel.respond: the bus refused a reply on ${r.topic}: ${msg.p.error.message}`,
          );
        if (msg.re !== undefined && r.replies.delete(msg.re)) endIfDone(r);
        return;
      }
      if (msg.t !== 'deliver') return;
      const points = deliveryPoints(
        msg.p.seq,
        msg.p.records.map((rec) => rec.offset),
        r.highest,
      );
      const at = link.interrupts();
      for (const [i, rec] of msg.p.records.entries()) {
        // Checked before each record, since a handler may call off(), destroy
        // the kernel or crash the bus: after off() nothing new starts
        // (decision 7), and a record from a dead bus is never answered.
        if (
          r.stopped ||
          r.port !== port ||
          r.gen !== link.gen() ||
          responders.get(r.id) !== r ||
          link.interrupts() !== at
        )
          return;
        r.highest = Math.max(r.highest, rec.offset);
        const point = points[i];
        if (point) runRespond(r, port, rec, r.running.add(point));
      }
    });
    port.start();
    r.subscribing = `subscribe${++replyIds}`;
    port.postMessage({
      v: 1,
      t: 'subscribe',
      id: r.subscribing,
      p: { topic: r.topic, from: 'latest' },
    });
  };

  /**
   * Runs the handler for one delivered record at once (decision 6). Its
   * reply goes out on `port` only while the bus that delivered the record
   * runs (decision 8). A record without `req` isn't a request: it settles
   * at once.
   */
  const runRespond = (r: Responder, port: MessagePort, rec: BusRecord, token: number): void => {
    const job: RespondRun = { ac: new AbortController() };
    const settled = (): void => {
      // Forgotten when its bus died: nothing to commit on the new one.
      if (!r.runs.delete(job)) return;
      if (r.stopped) {
        endIfDone(r);
        return;
      }
      settleRun(r, token);
    };
    if (!rec.req) {
      settleRun(r, token);
      return;
    }
    r.runs.add(job);
    const reply = (value: unknown): void => {
      if (r.runs.has(job)) {
        const id = `respond${++replyIds}`;
        try {
          port.postMessage({
            v: 1,
            t: 'reply',
            id,
            p: { topic: r.topic, offset: rec.offset, value },
          });
          r.replies.add(id);
        } catch (err) {
          // A value structured clone can't copy (a function, a Symbol...):
          // nothing is sent, as for a handler that throws (decision 4).
          console.error(`[isoloop] kernel.respond could not send the reply on ${r.topic}`, err);
        }
      }
      settled();
    };
    const failed = (err: unknown): void => {
      // Once aborted, a failure is dropped as a reply would be (ADR 0030, amended).
      if (!job.ac.signal.aborted)
        console.error(`[isoloop] kernel.respond handler threw on ${r.topic}`, err);
      settled();
    };
    let out: unknown;
    try {
      out = r.handler(rec, job.ac.signal);
    } catch (err) {
      failed(err);
      return;
    }
    Promise.resolve(out).then(reply, failed);
  };

  /**
   * Ends a stopped responder once no handler runs and the bus has answered
   * every reply it sent (decision 7). The wait for those answers ends when
   * they come, or when the bus dies (`lost`) or the kernel is destroyed.
   */
  const endIfDone = (r: Responder): void => {
    if (r.stopped && r.runs.size === 0 && r.replies.size === 0) endResponder(r.id, true);
  };

  /** Ends a stopped responder's connection, detaching it with its offsets dropped when a bus runs. */
  const endResponder = (id: string, detach: boolean): void => {
    const r = responders.get(id);
    if (!r) return;
    responders.delete(id);
    r.committer?.dispose();
    r.port?.close();
    for (const held of r.held.splice(0)) link.send(held);
    link.end(id, !detach);
  };

  return {
    has: (id) => responders.has(id),

    add(id, topic, handler) {
      responders.set(id, {
        id,
        topic,
        handler,
        port: null,
        committer: null,
        running: createRunning(),
        highest: -1,
        runs: new Set(),
        replies: new Set(),
        stopped: false,
        gen: -1,
        subscribing: undefined,
        held: [],
      });
      // With no bus running, the next one binds it first.
      if (link.up() && !link.down()) bindRespond(id, false);
      return () => {
        const r = responders.get(id);
        if (!r || r.stopped) return;
        r.stopped = true;
        // No commits after off(): the broker would refuse them (decision 7).
        r.committer?.dispose();
        if (r.port && r.gen === link.gen() && link.up())
          r.port.postMessage({ v: 1, t: 'unsubscribe', p: { topic } });
        endIfDone(r);
      };
    },

    hold(msg) {
      if (msg.t !== 'request') return false;
      for (const r of responders.values()) {
        // `subscribing` is set only while the bus it's bound to runs.
        if (r.topic !== msg.p.topic || r.subscribing === undefined) continue;
        r.held.push(msg);
        return true;
      }
      return false;
    },

    unhold(msg) {
      for (const r of responders.values()) {
        const h = r.held.indexOf(msg);
        if (h >= 0) r.held.splice(h, 1);
      }
    },

    lost() {
      // All of them first: an `abort` listener may request on a topic whose
      // responder comes later here, and no responder holds that (#864).
      for (const r of responders.values()) {
        // Held requests count as sent to the dead bus: the controller queues them again.
        r.held.length = 0;
        r.subscribing = undefined;
      }
      for (const [id, r] of responders) {
        for (const job of r.runs) job.ac.abort();
        r.runs.clear();
        // The dead bus answers no reply.
        r.replies.clear();
        if (r.stopped) endResponder(id, false);
      }
    },

    rebind(gen) {
      for (const [id, r] of responders) if (!r.stopped && r.gen < gen) bindRespond(id, r.gen >= 0);
    },

    destroy() {
      for (const r of responders.values()) {
        for (const job of r.runs) job.ac.abort();
        r.runs.clear();
        r.replies.clear();
        r.committer?.dispose();
        r.port?.close();
      }
      responders.clear();
    },
  };
}
