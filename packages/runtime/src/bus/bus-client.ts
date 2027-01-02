/*
 * The isolate's bus client (design §5, §6.3, ADR 0007). Talks to the bus
 * worker over the port from `init`, never through the main thread (ADR 0005).
 *
 * - `publish` resolves on the broker's `result`, or rejects with a `BusError`.
 *   The publishes made in one microtask go out together, as one `publishes`
 *   message answered by one `results` (ADR 0028, decision 1); a lone one goes
 *   as `publish`. Anything else sent meanwhile sends them first, so the bus
 *   sees messages in the order they were made.
 * - `subscribe` runs handlers one record at a time, in order. With
 *   `autoCommit` (default) a record counts as settled once its handler
 *   returns, so delivery is at least once. A handler that throws stops the
 *   subscription's commits: the record and those after it are redelivered on
 *   the next start.
 * - Settled offsets go out together, one `commits` per commit interval, or
 *   earlier at half a subscription's credit and on `close` (ADR 0016,
 *   decision 1). A crash can redeliver up to one interval of records. Each
 *   entry carries the delivery `seq` settled whole so far, so a group
 *   commit can't cover a record redelivered to this member after it
 *   (ADR 0016, points 10–12), and how many records of the next delivery
 *   are settled, so a crash partway through a delivery keeps them (point
 *   17). Records settle in the order they arrived: a commit by hand settles
 *   that record and every one delivered before it.
 * - On `reattach` (a bus restart) it swaps the port, drops the commits still
 *   pending (the new broker would reject them before the subscriptions, so a
 *   persistent topic redelivers up to one interval, as after a crash; ADR
 *   0016, decision point 3), sends every subscription again and re-sends
 *   every publish the old bus never answered, in order. Replies to records
 *   from the old bus are dropped, those still waiting and those made later:
 *   on a memory topic their offset can name another request on the new bus.
 *   Each publish and request carries `(epoch, seq)`, so a persistent topic
 *   doesn't append a re-send the old bus already wrote (ADR 0007, step 5).
 * - `watch` reads the current value per key instead of the stream; its
 *   views and their `seen` are in `watches.ts` (ADR 0023). `seen` rides on
 *   the same `commits`.
 */
import {
  BusError,
  createCommitter,
  deepFreeze,
  DEFAULT_COMMIT_INTERVAL_MS,
  deliveryPoints,
  isBusToIsolate,
  notEncodable,
  type BusRecord,
  type BusToIsolate,
  type CallResult,
  type CommitOffsets,
  type CommitPoint,
  type IsolateToBus,
  type OnView,
  type PublishEntry,
  type StartPosition,
  type TopicRef,
  type TypedRecord,
  type WatchOptions,
} from '@isoloop/protocol';
import { createWatches, isThenable } from '@isoloop/protocol/watches';

export type { OnView, WatchOptions } from '@isoloop/protocol';

/** `bus.request`'s options. @experimental */
export type RequestOptions = {
  /** The request record's key. Default: none. */
  key?: string;
  /** How long to wait for a reply, in ms; the call then rejects with `BusError('timeout')`. Default 30 000 (30 s). */
  timeoutMs?: number;
};

/** `bus.subscribe`'s options. */
export type SubscribeOptions = {
  /**
   * Where to start. Default `latest`. With `group`, it applies only while the
   * group has no committed offset: a group that has committed resumes after
   * it, and a member joining a group that has members takes records from
   * where the group is. After a bus restart, a running subscription without a
   * group carries on after its commit on a persistent topic. On a memory topic
   * it gets every record the new bus has, whatever its `from`; with `latest`,
   * it skips those a seed copied. A group there starts where its first member
   * to arrive would.
   */
  from?: StartPosition;
  /** Share the topic with other subscribers of the same group: each record goes to one of them. Default: none. @experimental */
  group?: string;
  /** Commit each record once its handler settles. Default true. @experimental */
  autoCommit?: boolean;
  /**
   * A bus restart lost this memory topic. Clear what was built from it;
   * records from the new bus follow. Default: none.
   */
  onReset?: () => void;
  /**
   * Records in `[from, to]` were dropped by retention before they reached
   * this subscription, for example while the isolate was suspended. Default: none.
   */
  onGap?: (gap: { from: number; to: number }) => void;
};

/** An isolate's side of the bus: `ctx.bus`, on its own port to the bus worker. */
export interface BusClient {
  /**
   * Appends a record to a topic: `publish(count, 1)`, or
   * `publish(prices, 102, { key: 'AAPL' })` with a key.
   * @param topic The topic, from the contracts.
   * @param value The record's value, checked against the topic's schema.
   * @param opts The record's `key`. Default: none.
   * @returns Resolves once the broker has appended the record.
   * @throws Rejects with a `BusError`, for example `forbidden` without a
   *   publish grant, `invalid` when the value fails the schema,
   *   `not_encodable` when it can't be copied to the bus worker (a function,
   *   for example), or `bus_unavailable` while 1,000 calls wait for an answer.
   */
  publish<In>(
    topic: TopicRef<In, any, any, any>,
    value: In,
    opts?: { key?: string },
  ): Promise<void>;
  /**
   * Delivers a topic's records to `fn`, one at a time, in order: the next
   * waits until `fn`'s promise settles. One subscription per topic:
   * subscribing again replaces the last one.
   * @param topic The topic, from the contracts.
   * @param fn Called with each record.
   * @param opts Where to start, the group, and the reset and gap handlers.
   * @returns The function that unsubscribes.
   */
  subscribe<Out>(
    topic: TopicRef<any, Out, any, any>,
    fn: (r: TypedRecord<Out>) => void | Promise<void>,
    opts?: SubscribeOptions,
  ): () => void;
  /**
   * Appends a request record to a topic with a `reply` schema and waits for
   * its reply. The first reply the bus receives settles the request.
   * @param topic A topic with a `reply` schema.
   * @param value The request's value, checked against the topic's schema.
   * @param opts The key and the timeout.
   * @returns The reply's value, checked against the `reply` schema.
   * @throws Rejects with a `BusError`: `timeout` after `timeoutMs` (default
   *   30 s); `dropped` at once when the topic's retention removed the request
   *   before the bus delivered it to any subscriber; `not_requestable`,
   *   `forbidden`, `invalid` or `reply_invalid` from the broker;
   *   `not_encodable` when the value can't be copied to the bus worker.
   * @experimental
   */
  request<In, ROut>(
    topic: TopicRef<In, any, any, ROut>,
    value: In,
    opts?: RequestOptions,
  ): Promise<ROut>;
  /**
   * Answers a request record delivered to this isolate.
   * @param record The request, as the subscription delivered it.
   * @param value The answer; the broker checks it against the topic's `reply` schema.
   * @returns Resolves once the broker has the reply. A reply to a record
   *   delivered before a bus restart is dropped and resolves with no error:
   *   the request is answered again if the new bus delivers it again.
   * @throws `Error` for a record not delivered to this isolate; rejects with a
   *   `BusError`: `reply_invalid` and others from the broker, or
   *   `not_encodable` when the value can't be copied to the bus worker.
   * @experimental
   */
  reply(record: TypedRecord<unknown>, value: unknown): Promise<void>;
  /**
   * Commits a record by hand, for `autoCommit: false`: that record and every
   * one delivered before it on its subscription count as settled.
   * @param record A record this isolate's subscription delivered.
   * @throws `Error` for a record not delivered to this isolate.
   * @experimental
   */
  commit(record: TypedRecord<unknown>): void;
  /**
   * A watcher skips values; use `subscribe` to get every record.
   *
   * Reads a topic's current value per key, not its stream: `onView` gets a
   * snapshot first, the newest retained value of each key it watches, then
   * the keys that changed. When several values arrive for one key between
   * two views, only the newest is passed on. Records with no key share the
   * key `null`. A key leaves the view when retention removes its newest
   * record. Several watches on one topic share one watch on the bus, so
   * each component can have its own. In a pool, the members' watches on a
   * topic share one watch for the pool's worker, and the values are always
   * deep-frozen, since the members share one realm. A member whose `onView`
   * returned a promise that hasn't settled 100 ms after a view is skipped,
   * and once it settles it gets one view with every key that changed
   * meanwhile. An `onView` that computes for longer isn't skipped: the
   * members share one thread, so the others wait until it returns. A woken
   * isolate's watches start again from a snapshot. Needs the subscribe grant
   * for the topic; a refused watch is reported as a non-fatal error.
   * @param topic The topic, from the contracts.
   * @param onView Called with the whole view and the keys that changed; the
   *   next view waits until it returns or its promise settles.
   * @param opts The keys to watch. Default: every key.
   * @returns The function that ends this watch.
   * @experimental
   */
  watch<Out>(
    topic: TopicRef<any, Out, any, any>,
    onView: OnView<Out>,
    opts?: WatchOptions,
  ): () => void;
}

export type BusClientOptions = {
  /** Unanswered publishes and requests before new ones reject with `bus_unavailable`. Default 1,000. */
  inboxLimit?: number;
  /** A handler threw: reported to the host as a non-fatal error. */
  onError?: (err: unknown) => void;
  /**
   * Woken from suspension (ADR 0001): `latest` subscriptions start from
   * `committed`, so the isolate replays what it missed while asleep.
   */
  wake?: boolean;
  now?: () => number;
  /** This instance's `epoch` for publish ids. Default: random, new per client. */
  epoch?: number;
  /** `KernelConfig.bus.commitIntervalMs`: 0 is every task. Default 100. */
  commitIntervalMs?: number;
  /** The broker's credit per subscription; commits go out early at half of it. Default 1,000. */
  credit?: number;
  /** `KernelConfig.dev`: deep-freeze the values a watch hands to `onView` (ADR 0023, point 40). Default `false`. */
  dev?: boolean;
  /**
   * A pool member's watch through its worker's hub (ADR 0023, point 35):
   * `watch` goes there instead of this client's port. Default: this port.
   */
  watchVia?: (topic: string, onView: OnView<unknown>, opts?: WatchOptions) => () => void;
};

/** A random epoch: a new isolate instance, so a new one per client. */
const randomEpoch = (): number => crypto.getRandomValues(new Uint32Array(1))[0] ?? 0;

const check = (r: CallResult): void => {
  if (!r.ok) throw new BusError(r.error);
};

/** Default request timeout, the broker's too. */
const REQUEST_TIMEOUT_MS = 30_000;

type Pending = {
  msg: IsolateToBus & { id: string };
  settle: (r: CallResult) => void;
};

type Sub = {
  topic: string;
  fn: (r: BusRecord) => void | Promise<void>;
  opts: SubscribeOptions;
  /** Records waiting for their handler, in order. */
  queue: BusRecord[];
  running: boolean;
  /** A handler threw: no more commits until the isolate restarts. */
  stuck: boolean;
  /** The highest offset delivered on this subscription and port, `-1` before any. */
  highest: number;
  /** Counts as running on the old bus: the next one is told so (`resent`). */
  taken?: true;
};

/** What a delivered record settles, and where it came from. */
type Delivered = {
  topic: string;
  sub: Sub;
  /** The port it came on: a record from before a bus restart commits nothing. */
  port: number;
  at: CommitPoint;
};

export type BusClientHandle = {
  client: BusClient;
  /** For the idle report: time since the last delivery, and calls waiting for an answer. */
  idle(): { sinceDeliveryMs: number; inFlight: number };
  /** Swaps to a new bus port after a bus restart. */
  reattach(port: MessagePort): void;
  /**
   * Sends pending commits and `seen`s, and stops their timers: shutdown, for every
   * reason. Resolves once the broker has them, so the host's `detach`, which
   * reaches the bus on another channel, can't overtake them.
   */
  close(): Promise<void>;
  /** A view reached this isolate through its pool's hub: a delivery for the idle report. */
  delivered(): void;
};

export function createBusClient(first: MessagePort, o: BusClientOptions = {}): BusClientHandle {
  const limit = o.inboxLimit ?? 1000;
  const now = o.now ?? (() => performance.now());
  let lastDelivery = now();
  let port = first;
  let nextId = 0;
  const epoch = o.epoch ?? randomEpoch();
  /** Publishes and requests sent by this instance: the `seq` of publish ids. */
  let seq = 0;
  const pending = new Map<string, Pending>();
  const subs = new Map<string, Sub>();
  /** Where each delivered record came from and what it settles, for `reply` and `commit`. */
  const delivered = new WeakMap<object, Delivered>();
  /** Counts bus ports: a new one after each bus restart. */
  let ports = 0;

  /**
   * Sends a call. A value that can't be copied to the bus rejects this call only (#738).
   * Any throw counts: a deeply nested value is a `RangeError` in Chromium (#762).
   */
  const post = (msg: Pending['msg']): void => {
    try {
      port.postMessage(msg);
    } catch (err) {
      const p = pending.get(msg.id);
      pending.delete(msg.id);
      p?.settle(notEncodable(err));
    }
  };

  /** Publishes held to the end of the microtask, in the order they were made. */
  let held: { msg: Pending['msg']; entry: PublishEntry }[] = [];
  /** Sends the held publishes: one alone as a `publish`, several as a `publishes`. */
  const flush = (): void => {
    if (held.length === 0) return;
    const out = held;
    held = [];
    const [only] = out;
    if (out.length === 1 && only) {
      post(only.msg);
      return;
    }
    try {
      port.postMessage({
        v: 1,
        t: 'publishes',
        p: { records: out.map((h) => h.entry) },
      } satisfies IsolateToBus);
    } catch {
      // Nothing was sent. One by one, only those that can't be copied fail.
      for (const h of out) post(h.msg);
    }
  };

  const send = (msg: IsolateToBus): void => {
    // Held publishes were made first: they go first.
    flush();
    port.postMessage(msg);
  };

  /** `reattach` is subscribing and watching again what already ran. */
  let resuming = false;
  const call = (msg: IsolateToBus): Promise<CallResult> => {
    // The limit is for new calls. The commits of a shutdown go out whatever
    // else is waiting (`close`), and so does what ran before a bus restart.
    if (pending.size >= limit && msg.t !== 'commits' && !resuming) {
      return Promise.resolve({
        ok: false,
        error: { code: 'bus_unavailable', message: tooManyCalls(limit) },
      });
    }
    const id = `b${++nextId}`;
    return new Promise((settle) => {
      const withId = { ...msg, id };
      pending.set(id, { msg: withId, settle });
      if (msg.t !== 'publish') {
        flush();
        post(withId);
        return;
      }
      if (held.length === 0) queueMicrotask(flush);
      held.push({ msg: withId, entry: { id, ...msg.p } });
    });
  };

  /** Sends a `commits` with these offsets and every `seen` still pending. */
  const sendCommits = (offsets: CommitOffsets): void => {
    clearSeenTimer();
    const msg = commitsOf(offsets, watches.takeSeen());
    if (msg) send(msg);
  };
  const intervalMs = o.commitIntervalMs ?? DEFAULT_COMMIT_INTERVAL_MS;
  let seenTimer: ReturnType<typeof setTimeout> | undefined;
  let seenQueued = false;
  const clearSeenTimer = (): void => {
    if (seenTimer !== undefined) clearTimeout(seenTimer);
    seenTimer = undefined;
    seenQueued = false;
  };
  const watches = createWatches({
    send,
    call: (msg) => call(msg),
    now,
    onError: (err) => o.onError?.(err),
    intervalMs,
    flushNow: () => sendCommits(committer.take() ?? []),
    flushSoon: () => {
      // At most one `commits` per interval: with the committer's, when it has offsets.
      if (intervalMs === 0) {
        if (seenQueued) return;
        seenQueued = true;
        queueMicrotask(() => {
          if (seenQueued) sendCommits(committer.take() ?? []);
        });
        return;
      }
      seenTimer ??= setTimeout(() => sendCommits(committer.take() ?? []), intervalMs);
    },
    delivered: () => {
      lastDelivery = now();
    },
    ...(o.dev ? { freeze: deepFreeze } : {}),
  });

  const committer = createCommitter({
    send: sendCommits,
    ...(o.commitIntervalMs === undefined ? {} : { intervalMs: o.commitIntervalMs }),
    ...(o.credit === undefined ? {} : { credit: o.credit }),
  });
  /**
   * Settles a record, and with it every record delivered before it on its
   * subscription. One from a replaced subscription or an old port is
   * dropped: its delivery `seq` means nothing to the broker now.
   */
  const commit = (d: Delivered): void => {
    if (subs.get(d.topic) !== d.sub || d.port !== ports) return;
    committer.settle(d.topic, d.at);
  };

  const drain = async (sub: Sub): Promise<void> => {
    if (sub.running) return;
    sub.running = true;
    while (sub.queue.length > 0 && subs.get(sub.topic) === sub) {
      const r = sub.queue.shift();
      if (!r) break;
      try {
        const done = sub.fn(r);
        // A synchronous handler settles in the same microtask: awaiting its
        // plain return value would yield once per record for nothing.
        // oxlint-disable-next-line no-await-in-loop -- one record at a time, in order, by design
        if (isThenable(done)) await done;
      } catch (err) {
        sub.stuck = true;
        o.onError?.(err);
      }
      const d = delivered.get(r);
      if (sub.opts.autoCommit !== false && !sub.stuck && d) commit(d);
    }
    sub.running = false;
  };

  const sendSubscribe = (sub: Sub): void => {
    const on = ports;
    const p = subscribeFields(sub, o.wake);
    void call({ v: 1, t: 'subscribe', p }).then((r) => {
      if (!r.ok) o.onError?.(new BusError(r.error));
      // `reattach` settles an unanswered one itself, and decides what it was.
      else if (on === ports) sub.taken = true;
    });
  };

  const receive = (msg: BusToIsolate): void => {
    switch (msg.t) {
      case 'result': {
        const p = msg.re === undefined ? undefined : pending.get(msg.re);
        if (!p || msg.re === undefined) return;
        pending.delete(msg.re);
        p.settle(msg.p);
        return;
      }
      case 'results': {
        for (const { re, p: r } of msg.p.results) {
          const p = pending.get(re);
          if (!p) continue;
          pending.delete(re);
          p.settle(r);
        }
        return;
      }
      case 'deliver': {
        const sub = subs.get(msg.p.topic);
        if (!sub) return;
        lastDelivery = now();
        const { gap } = msg.p;
        if (gap) {
          try {
            sub.opts.onGap?.(gap);
          } catch (err) {
            o.onError?.(err);
          }
        }
        const { records } = msg.p;
        const points = deliveryPoints(
          msg.p.seq,
          records.map((r) => r.offset),
          sub.highest,
        );
        records.forEach((r, i) => {
          const at = points[i];
          if (at) delivered.set(r, { topic: sub.topic, sub, port: ports, at });
        });
        sub.highest = points.at(-1)?.offset ?? sub.highest;
        sub.queue.push(...records);
        void drain(sub);
        return;
      }
      case 'reset': {
        const sub = subs.get(msg.p.topic);
        if (!sub) return;
        sub.queue.length = 0;
        sub.highest = -1;
        // Offsets from the lost log mean nothing in the new one.
        committer.drop(msg.p.topic);
        try {
          sub.opts.onReset?.();
        } catch (err) {
          o.onError?.(err);
        }
        return;
      }
      case 'view':
        watches.receive(msg);
        return;
      default: {
        const never: never = msg;
        return never;
      }
    }
  };

  const listen = (p: MessagePort): void => {
    p.addEventListener('message', (e: MessageEvent<unknown>) => {
      if (port === p && isBusToIsolate(e.data)) receive(e.data);
    });
    p.start();
  };
  listen(first);

  const client: BusClient = {
    async publish(topic, value, opts = {}) {
      const p: Extract<IsolateToBus, { t: 'publish' }>['p'] = {
        topic: topic.name,
        value,
        epoch,
        seq: ++seq,
      };
      if (opts.key !== undefined) p.key = opts.key;
      check(await call({ v: 1, t: 'publish', p }));
    },

    subscribe(topic, fn, opts = {}) {
      subs.get(topic.name)?.queue.splice(0);
      const sub: Sub = {
        topic: topic.name,
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the broker validated every record against the topic's schema
        fn: fn as (r: BusRecord) => void | Promise<void>,
        opts,
        queue: [],
        running: false,
        stuck: false,
        highest: -1,
      };
      subs.set(topic.name, sub);
      sendSubscribe(sub);
      return () => {
        if (subs.get(topic.name) !== sub) return;
        subs.delete(topic.name);
        // What it settled still counts: committed before it leaves.
        committer.flush();
        send({ v: 1, t: 'unsubscribe', p: { topic: topic.name } });
      };
    },

    async request(topic, value, opts = {}) {
      const timeoutMs = opts.timeoutMs ?? REQUEST_TIMEOUT_MS;
      const p: Extract<IsolateToBus, { t: 'request' }>['p'] = {
        topic: topic.name,
        value,
        timeoutMs,
        epoch,
        seq: ++seq,
      };
      if (opts.key !== undefined) p.key = opts.key;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<CallResult>((resolve) => {
        timer = setTimeout(() => {
          resolve({
            ok: false,
            error: { code: 'timeout', message: `No reply on ${topic.name} within ${timeoutMs} ms` },
          });
        }, timeoutMs);
      });
      const r = await Promise.race([call({ v: 1, t: 'request', p }), timeout]);
      clearTimeout(timer);
      check(r);
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the broker validated the reply against the topic's reply schema
      return (r as { value: unknown }).value as never;
    },

    async reply(record, value) {
      const d = delivered.get(record);
      if (d === undefined) throw new Error('reply: this record was not delivered to this isolate');
      // From before a bus restart: dropped, as in `reattach`.
      if (d.port !== ports) return;
      check(await call({ v: 1, t: 'reply', p: { topic: d.topic, offset: record.offset, value } }));
    },

    commit(record) {
      const d = delivered.get(record);
      if (d === undefined) throw new Error('commit: this record was not delivered to this isolate');
      commit(d);
    },

    watch(topic, onView, opts) {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the hub hands over what the broker validated, as the client's own watches do
      if (o.watchVia) return o.watchVia(topic.name, onView as OnView<unknown>, opts);
      return watches.watch(topic.name, onView, opts);
    },
  };

  return {
    client,
    idle: () => ({ sinceDeliveryMs: now() - lastDelivery, inFlight: pending.size }),
    reattach(next) {
      const old = port;
      port = next;
      ports++;
      old.close();
      listen(next);
      // Held publishes are pending too: re-sent below, one by one, in order.
      held = [];
      for (const p of pending.values()) {
        if (p.msg.t !== 'subscribe' && p.msg.t !== 'watch' && p.msg.t !== 'reply') continue;
        // A subscribe or watch is superseded by the one sent below. A reply
        // names its request by offset, and a memory topic numbers from 0
        // again on the new bus, where that offset can be another request
        // delivered to this isolate (#662). Dropped instead, as a reply to a
        // caller that died is: the request is answered again if it's
        // delivered again.
        pending.delete(p.msg.id);
        p.settle({ ok: true, value: null });
        // The old bus may have taken it: its answer can still be queued on
        // the old port, which `reattach` overtakes in Firefox and WebKit.
        // From `latest` it counts as running and from `earliest` as new: each
        // is the choice that never starts later (ADR 0007, step 3).
        const sub = p.msg.t === 'subscribe' ? subs.get(p.msg.p.topic) : undefined;
        if (sub && sub.opts.from !== 'earliest') sub.taken = true;
      }
      const unanswered = [...pending.values()];
      // Pending commits are dropped, not sent: the new broker accepts a
      // commit only for a topic this connection subscribes to, and these
      // would arrive first. A persistent topic redelivers up to one interval
      // instead, the same window as after a crash (ADR 0016, decision point
      // 3). Then subscriptions, then the publishes and requests the old bus
      // never answered, in the order they were sent. Its memory log is gone,
      // so nothing duplicates there; a persistent topic answers what it
      // already holds by its id.
      committer.take();
      clearSeenTimer();
      resuming = true;
      for (const sub of subs.values()) {
        sub.queue.length = 0;
        // A new connection numbers its deliveries from 1 again (ADR 0016, point 13).
        sub.highest = -1;
        sendSubscribe(sub);
      }
      // Watches again with `have`: the new bus sends only what differs (ADR 0023, point 23).
      watches.reattach();
      resuming = false;
      for (const p of unanswered) post(p.msg);
    },
    async close() {
      const msg = commitsOf(committer.take() ?? [], watches.takeSeen());
      committer.dispose();
      clearSeenTimer();
      if (msg) await call(msg);
    },
    delivered() {
      lastDelivery = now();
    },
  };
}

// Below the client so the line numbers the diagrams cite stay put.
const commitsOf = (
  offsets: CommitOffsets,
  seen: { topic: string; vseq: number }[],
): Extract<IsolateToBus, { t: 'commits' }> | undefined => {
  if (offsets.length === 0 && seen.length === 0) return undefined;
  return { v: 1, t: 'commits', p: seen.length > 0 ? { offsets, seen } : { offsets } };
};

const subscribeFields = (sub: Sub, wake: boolean | undefined) => {
  const p: Extract<IsolateToBus, { t: 'subscribe' }>['p'] = {
    topic: sub.topic,
    from: sub.opts.from ?? 'latest',
    resent: sub.taken === true,
  };
  if (wake && p.from === 'latest') p.from = 'committed';
  if (sub.opts.group !== undefined) p.group = sub.opts.group;
  return p;
};

const tooManyCalls = (limit: number): string =>
  `Too many bus calls waiting for an answer (limit ${limit.toLocaleString('en-US')}): await publishes or keep fewer in flight`;
