import {
  isSystemTopic,
  matchAny,
  messageOf,
  type CallResult,
  type ErrorCode,
} from '@isoloop/protocol';
import type { AppendId, LogEngine, NewRecord } from '../engine/types';
import { check } from './check';
import {
  DEFAULT_REQUEST_TIMEOUT_MS,
  HOST_PRODUCER,
  KERNEL_PRODUCER,
  fail,
  isObject,
  validate,
  type Connection,
  type Message,
  type Reply,
  type Pending,
  type Topic,
  type Validated,
} from './connection';
import type { RequestBook } from './requests';
import { estimateSize } from './size';

/**
 * Who is publishing: an isolate (grants apply), the host (`kernel.publish`), or the kernel itself (system topics).
 *
 * @internal
 */
export type Publisher =
  | { kind: 'isolate'; isolateId: string }
  | { kind: 'host' }
  | { kind: 'kernel' };

/**
 * A message's `(epoch, seq)`, when it carries both as numbers.
 *
 * @internal
 */
export function publishId(p: { epoch?: unknown; seq?: unknown }): AppendId | undefined {
  const { epoch, seq } = p;
  return typeof epoch === 'number' && typeof seq === 'number' ? { epoch, seq } : undefined;
}

const isolate = (conn: Connection): Publisher => ({ kind: 'isolate', isolateId: conn.isolateId });

/** What the publish pipeline needs from the broker. */
export type PublishingOptions = {
  engine: LogEngine;
  now: () => number;
  dev: boolean;
  topics: ReadonlyMap<string, Topic>;
  conns: ReadonlyMap<string, Connection>;
  requests: RequestBook;
  /** A record is in the log: whoever waits for it hears of it here. */
  onAppended: (
    topic: string,
    rec: NewRecord,
    offset: number,
    bytes: number,
    pool: string | undefined,
  ) => void;
  /** A malformed message was dropped. */
  onDropped: () => void;
};

/** From a publish to its record in the log and the answer to its publisher (design §6.3). */
export class Publishing {
  readonly #engine: LogEngine;
  readonly #now: () => number;
  readonly #dev: boolean;
  readonly #topics: ReadonlyMap<string, Topic>;
  readonly #conns: ReadonlyMap<string, Connection>;
  readonly #requests: RequestBook;
  readonly #onAppended: PublishingOptions['onAppended'];
  readonly #onDropped: () => void;
  /** Answers to `publishes` records, per connection, sent together at the end of the microtask. */
  readonly #results = new Map<Connection, { re: string; p: CallResult }[]>();
  /** Rejected publishes and requests, by error code. */
  readonly rejected: Partial<Record<ErrorCode, number>> = {};
  /** The origin's storage is full (M2b task 14): persistent topics refuse publishes. */
  storageFull = false;

  constructor(opts: PublishingOptions) {
    this.#engine = opts.engine;
    this.#now = opts.now;
    this.#dev = opts.dev;
    this.#topics = opts.topics;
    this.#conns = opts.conns;
    this.#requests = opts.requests;
    this.#onAppended = opts.onAppended;
    this.#onDropped = opts.onDropped;
  }

  /** An isolate's `publish`. */
  onPublish(conn: Connection, p: Message<'publish'>, reply: Reply): void {
    conn.counts.publish++;
    const key: unknown = p.key;
    if (key !== undefined && typeof key !== 'string') {
      reply(fail('invalid', 'key must be a string'));
      return;
    }
    this.publish(isolate(conn), p.topic, key, p.value, undefined, reply, publishId(p));
  }

  /** An isolate's `publishes`. */
  onPublishes(conn: Connection, p: Message<'publishes'>): void {
    conn.counts.publishes++;
    // Each record goes through the publish pipeline in order, as if sent
    // alone; the answers settled together go back in one `results`.
    const records: unknown = p.records;
    if (!Array.isArray(records)) {
      this.#onDropped();
      return;
    }
    const self = isolate(conn);
    for (const e of records as unknown[]) {
      if (!isObject(e) || typeof e['id'] !== 'string') {
        this.#onDropped();
        continue;
      }
      const id = e['id'];
      const answer = (r: CallResult): void => this.#queueResult(conn, id, r);
      const { topic, key } = e;
      if (typeof topic !== 'string') {
        answer(fail('invalid', 'each record needs a topic'));
        continue;
      }
      if (key !== undefined && typeof key !== 'string') {
        answer(fail('invalid', 'key must be a string'));
        continue;
      }
      this.publish(self, topic, key, e['value'], undefined, answer, publishId(e));
    }
  }

  /** An isolate's `request`. */
  onRequest(conn: Connection, id: string | undefined, p: Message<'request'>, reply: Reply): void {
    const key: unknown = p.key;
    const timeoutMs: unknown = p.timeoutMs;
    if (id === undefined) {
      this.#onDropped(); // nowhere to send the answer
      return;
    }
    if (key !== undefined && typeof key !== 'string') {
      reply(fail('invalid', 'key must be a string'));
      return;
    }
    const ms =
      typeof timeoutMs === 'number' && timeoutMs > 0 ? timeoutMs : DEFAULT_REQUEST_TIMEOUT_MS;
    // Only failures answer the request here; success is the reply.
    const onFail = (r: CallResult): void => {
      if (!r.ok) reply(r);
    };
    this.publish(
      isolate(conn),
      p.topic,
      key,
      p.value,
      { from: conn, id, timeoutMs: ms },
      onFail,
      publishId(p),
    );
  }

  #queueResult(conn: Connection, re: string, p: CallResult): void {
    const queued = this.#results.get(conn);
    if (queued) {
      queued.push({ re, p });
      return;
    }
    const results = [{ re, p }];
    this.#results.set(conn, results);
    queueMicrotask(() => {
      this.#results.delete(conn);
      conn.counts.results++;
      conn.port.post({ v: 1, t: 'results', p: { results } });
    });
  }

  /** The publish pipeline (design §6.3): ACL, topic, size, schema, append, reply, fan-out. */
  publish(
    from: Publisher,
    name: string,
    key: string | undefined,
    value: unknown,
    req: Pending['req'],
    done: (r: CallResult) => void,
    id?: AppendId,
  ): void {
    const settle = (r: CallResult): void => {
      if (!r.ok) this.rejected[r.error.code] = (this.rejected[r.error.code] ?? 0) + 1;
      done(r);
    };
    const system = isSystemTopic(name);
    if (from.kind === 'kernel' ? !system : system) {
      settle(fail('forbidden', `${from.kind} may not publish to ${name}`));
      return;
    }
    let pool: string | undefined;
    if (from.kind === 'isolate') {
      const conn = this.#conns.get(from.isolateId);
      pool = conn?.pool;
      if (!conn || !matchAny(conn.grants.publish, name)) {
        settle(fail('forbidden', `no publish grant for ${name}`));
        return;
      }
    }
    const topic = this.#topics.get(name);
    if (!topic) {
      settle(fail('unknown_topic', `unknown topic ${name}`));
      return;
    }
    if (req && !topic.def.reply) {
      settle(fail('not_requestable', `${name} has no reply schema`));
      return;
    }
    const bytes = estimateSize(value, topic.maxBytes);
    if (bytes > topic.maxBytes) {
      settle(fail('too_large', `record is over ${topic.maxBytes} bytes`));
      return;
    }

    const pending: Pending = {
      bytes,
      producer:
        from.kind === 'isolate'
          ? from.isolateId
          : from.kind === 'host'
            ? HOST_PRODUCER
            : KERNEL_PRODUCER,
      pool,
      key,
      req,
      ...(id ? { id } : {}),
      done: false,
      result: undefined,
      settle,
    };
    this.enqueue(name, topic, pending, validate(topic.def.schema, value));
  }

  /** Appends `pending` once its validation is done and everything ahead of it on the topic is. */
  enqueue(
    name: string,
    topic: Topic,
    pending: Pending,
    result: Validated | Promise<Validated>,
  ): void {
    if (!(result instanceof Promise) && topic.queue.length === 0 && !topic.seeding) {
      // Fast path: nothing ahead of this publish on the topic.
      pending.result = result;
      this.#finish(name, topic, pending);
      return;
    }
    topic.queue.push(pending);
    void Promise.resolve(result).then((r) => {
      pending.result = r;
      pending.done = true;
      this.drain(name, topic);
    });
  }

  /** Finishes queued publishes in order, stopping at the first still validating. */
  drain(name: string, topic: Topic): void {
    if (topic.seeding) return;
    while (topic.queue[0]?.done) {
      const next = topic.queue.shift();
      if (next) this.#finish(name, topic, next);
    }
  }

  #finish(name: string, topic: Topic, p: Pending): void {
    if (p.id && this.#engine.durable(name)) {
      // A re-send after a bus crash of a publish already on disk (ADR 0007,
      // step 5): answered with the original offset, not appended again.
      const prior = this.#engine.appended(name, p.producer, p.id);
      if (prior !== undefined) {
        if (p.req) this.#requests.open(name, prior, p.req);
        this.#ackDurable(name, prior, p);
        return;
      }
    }
    const checked = check(name, p.result, this.#dev, topic.def.durability === 'persistent');
    if (!checked.ok) {
      p.settle(checked);
      return;
    }
    if (this.storageFull && this.#engine.durable(name)) {
      p.settle(fail('quota_exceeded', `${name}: the origin's storage is full`));
      return;
    }
    let rec: NewRecord = { value: checked.value, ts: p.ts ?? this.#now(), producer: p.producer };
    if (p.key !== undefined) rec = { ...rec, key: p.key };
    if (p.req) {
      const { via } = p.req;
      rec = {
        ...rec,
        req: { from: p.req.from.isolateId, id: p.req.id, ...(via === undefined ? {} : { via }) },
      };
    }
    let offset: number;
    try {
      offset = this.#engine.append(name, rec, p.id);
    } catch (e) {
      // Nothing was stored. The output is read again here, and this time it threw.
      p.settle(fail('not_encodable', `${name}: ${messageOf(e)}`));
      return;
    }
    const durable = this.#engine.durable(name);
    if (durable) this.#requests.appended(name, offset);
    topic.records++;
    topic.bytes += p.bytes;
    if (p.req) this.#requests.open(name, offset, p.req);
    if (durable) this.#ackDurable(name, offset, p);
    else p.settle({ ok: true, value: { offset } });
    this.#requests.dropEvicted(name);
    this.#onAppended(name, rec, offset, p.bytes, p.pool);
  }

  /** Acknowledged once its batch is on disk (ADR 0007, decision 2). */
  #ackDurable(name: string, offset: number, p: Pending): void {
    this.#engine.flush().then(
      () => p.settle({ ok: true, value: { offset } }),
      (e: unknown) =>
        p.settle(
          e instanceof DOMException && e.name === 'QuotaExceededError'
            ? fail('quota_exceeded', `${name}: the origin's storage is full`)
            : fail('bus_unavailable', `${name}: write failed: ${String(e)}`),
        ),
    );
  }
}
