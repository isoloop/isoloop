import type { CallResult, Issue } from '@isoloop/protocol';
import type { LogEngine } from '../engine/types';
import { check, notCloned } from './check';
import {
  DEFAULT_REQUEST_TIMEOUT_MS,
  fail,
  isOffset,
  reqKey,
  validate,
  type Connection,
  type Pending,
  type Request,
  type Subscription,
  type Timers,
  type Topic,
  type Validated,
} from './connection';
import { estimateSize } from './size';

/** What the request book needs from the broker. */
export type RequestBookOptions = {
  engine: LogEngine;
  timers: Timers;
  dev: boolean;
  topics: ReadonlyMap<string, Topic>;
  conns: ReadonlyMap<string, Connection>;
};

const invalidReply = (name: string, issues?: Issue[]): CallResult =>
  fail('reply_invalid', `invalid reply on ${name}`, issues ? { issues } : {});

/** Requests waiting for their first reply (design §6.3, ADR 0003 decisions 15–16). */
export class RequestBook {
  readonly #engine: LogEngine;
  readonly #timers: Timers;
  readonly #dev: boolean;
  readonly #topics: ReadonlyMap<string, Topic>;
  readonly #conns: ReadonlyMap<string, Connection>;
  readonly #requests = new Map<string, Request>();
  /**
   * The first offset this bus appended, per persistent topic: a record
   * below it was written by an earlier bus, before a restart.
   */
  readonly #firstAppended = new Map<string, number>();
  /**
   * Requests an earlier bus wrote that this bus has opened, per topic. Each
   * opens once: one answered or expired here isn't opened again by a later
   * delivery. Bounded by the request records the earlier bus left in the log.
   */
  readonly #openedBefore = new Map<string, Set<number>>();
  /**
   * Open request offsets per topic that may not be delivered yet, and the
   * tail last seen there: when retention moves the tail past one nobody was
   * handed, its caller gets `dropped` (ADR 0018, decision 5).
   */
  readonly #undelivered = new Map<string, { offsets: number[]; tail: number }>();

  constructor(opts: RequestBookOptions) {
    this.#engine = opts.engine;
    this.#timers = opts.timers;
    this.#dev = opts.dev;
    this.#topics = opts.topics;
    this.#conns = opts.conns;
  }

  /** Notes where this bus's own records start. For a persistent topic only: the caller checks. */
  appended(topic: string, offset: number): void {
    if (!this.#firstAppended.has(topic)) this.#firstAppended.set(topic, offset);
  }

  /** Opens the request a record carries: its first reply goes to `req.from`. */
  open(topic: string, offset: number, req: NonNullable<Pending['req']>): void {
    const key = reqKey(topic, offset);
    const early = this.#requests.get(key);
    if (early && early.caller === undefined) {
      // Delivered again after a bus restart before this re-send: its
      // recipients may answer, and an answer already given goes out now.
      early.caller = req.from;
      early.id = req.id;
      this.#expire(key, early, req.timeoutMs);
      if (early.held) this.#post(topic, req.from, req.id, early.held);
      early.held = undefined;
      return;
    }
    if (this.#writtenBefore(topic, offset)) this.#firstOpen(topic, offset);
    const entry: Request = {
      caller: req.from,
      id: req.id,
      recipients: new Set(),
      done: false,
      timer: {},
    };
    this.#requests.set(key, entry);
    this.#expire(key, entry, req.timeoutMs);
    let u = this.#undelivered.get(topic);
    if (!u) {
      u = { offsets: [], tail: this.#engine.tail(topic) };
      this.#undelivered.set(topic, u);
    }
    u.offsets.push(offset);
  }

  /** Forgets a request after `ms`. Kept after the first reply until then, so later replies get already_replied. */
  #expire(key: string, req: Request, ms: number): void {
    const timer = {};
    req.timer = timer;
    this.#timers.set(() => {
      if (this.#requests.get(key)?.timer === timer) this.#requests.delete(key);
    }, ms);
  }

  /**
   * Notes that a request record went to `sub`'s isolate, so it may reply.
   * A request an earlier bus wrote, delivered again on a connection
   * reattached after the restart, opens before its caller re-sends it
   * (ADR 0007, step 5): the reply is held for the re-send, up to the
   * default request timeout.
   */
  delivered(sub: Subscription, offset: number): void {
    const key = reqKey(sub.topic, offset);
    let req = this.#requests.get(key);
    if (
      !req &&
      sub.conn.reset &&
      this.#writtenBefore(sub.topic, offset) &&
      this.#firstOpen(sub.topic, offset)
    ) {
      req = { caller: undefined, id: '', recipients: new Set(), done: false, timer: {} };
      this.#requests.set(key, req);
      this.#expire(key, req, DEFAULT_REQUEST_TIMEOUT_MS);
    }
    req?.recipients.add(sub.conn.isolateId);
  }

  /** Marks a request an earlier bus wrote as opened here; false if it already was. */
  #firstOpen(topic: string, offset: number): boolean {
    let opened = this.#openedBefore.get(topic);
    if (!opened) {
      opened = new Set();
      this.#openedBefore.set(topic, opened);
    }
    if (opened.has(offset)) return false;
    opened.add(offset);
    return true;
  }

  /** True for a record of a persistent topic that an earlier bus wrote. */
  #writtenBefore(topic: string, offset: number): boolean {
    return this.#engine.durable(topic) && offset < (this.#firstAppended.get(topic) ?? Infinity);
  }

  /**
   * Answers `dropped` to each caller whose request retention removed before
   * the bus delivered it to any subscriber (ADR 0018, decision 5). A request
   * already delivered stays its responder's to answer. Runs only when the
   * topic's tail has moved.
   */
  dropEvicted(topic: string): void {
    const u = this.#undelivered.get(topic);
    if (!u) return;
    const tail = this.#engine.tail(topic);
    if (tail === u.tail) return;
    u.tail = tail;
    const kept: number[] = [];
    for (const offset of u.offsets) {
      if (offset >= tail) {
        kept.push(offset);
        continue;
      }
      const req = this.#requests.get(reqKey(topic, offset));
      if (!req?.caller || req.done || req.recipients.size > 0) continue;
      req.done = true;
      const callerAlive = this.#alive(req.caller);
      if (callerAlive) {
        this.#post(
          topic,
          req.caller,
          req.id,
          fail(
            'dropped',
            "the request was dropped: the topic's retention was full; retry or raise retention",
          ),
        );
      }
    }
    if (kept.length === 0) this.#undelivered.delete(topic);
    else u.offsets = kept;
  }

  /** An isolate's or the host's reply: the first one received answers the request. */
  reply(
    conn: Connection,
    name: string,
    offset: unknown,
    value: unknown,
    settle: (r: CallResult) => void,
  ): void {
    const topic = this.#topics.get(name);
    if (!topic) {
      settle(fail('unknown_topic', `unknown topic ${name}`));
      return;
    }
    const schema = topic.def.reply;
    if (!schema) {
      settle(fail('not_requestable', `${name} has no reply schema`));
      return;
    }
    if (!isOffset(offset)) {
      settle(fail('invalid', 'offset must be a non-negative integer'));
      return;
    }
    const req = this.#requests.get(reqKey(name, offset));
    if (!req) {
      const rec = this.#engine.read(name, offset, 1)[0];
      settle(
        rec?.offset === offset && rec.req
          ? fail('timeout', `request ${name}@${offset} has expired`)
          : fail('invalid', `${name}@${offset} is not a request`),
      );
      return;
    }
    if (!req.recipients.has(conn.isolateId)) {
      settle(fail('forbidden', `request ${name}@${offset} was not delivered to you`));
      return;
    }
    if (req.done) {
      settle(fail('already_replied', `request ${name}@${offset} has an answer`));
      return;
    }
    if (estimateSize(value, topic.maxBytes) > topic.maxBytes) {
      settle(fail('too_large', `reply is over ${topic.maxBytes} bytes`));
      return;
    }
    // The first reply received settles the request, before its check runs:
    // with an async `reply` schema, a later reply whose check finishes first
    // still gets already_replied, and this check's result is the answer.
    req.done = true;
    const answer = (r: Validated): void => {
      const checked = check(name, r, this.#dev);
      let forCaller: CallResult = checked;
      if (!checked.ok) {
        settle(checked);
        forCaller = invalidReply(name, checked.error.issues);
      }
      const { caller } = req;
      // Held for a caller that hasn't re-sent its request since a bus restart.
      if (caller === undefined) req.held = forCaller;
      // A caller that died meanwhile gets nothing; the reply is dropped.
      const callerAlive = caller !== undefined && this.#alive(caller);
      const refused = callerAlive ? this.#post(name, caller, req.id, forCaller) : undefined;
      if (checked.ok) settle(refused ?? { ok: true, value: { delivered: callerAlive } });
    };
    const result = validate(schema, value);
    if (result instanceof Promise) void result.then(answer);
    else answer(result);
  }

  /** True for the host, or an isolate still on the connection it made the request on. */
  #alive(caller: Connection): boolean {
    return caller.host === true || this.#conns.get(caller.isolateId) === caller;
  }

  /**
   * Answers the caller. Without `dev` nothing has checked that the reply can be
   * copied: when it can't, the caller gets `reply_invalid`, and this returns
   * the error for who replied.
   */
  #post(name: string, conn: Connection, re: string, p: CallResult): CallResult | undefined {
    conn.counts.result++;
    try {
      conn.port.post({ v: 1, t: 'result', re, p });
      return undefined;
    } catch (e) {
      conn.port.post({ v: 1, t: 'result', re, p: invalidReply(name) });
      return notCloned(e);
    }
  }
}
