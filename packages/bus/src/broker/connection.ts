/** The broker's records of topics, connections, subscriptions, groups and requests, with the checks they need. */
import {
  textOf,
  type BusToIsolate,
  type CallError,
  type CallResult,
  type ErrorCode,
  type Grants,
  type Issue,
  type IsolateToBus,
  type RequestVia,
  type StartPosition,
  type WatchKey,
} from '@isoloop/protocol';
import { toIssues, type StandardSchemaV1 } from '../contracts/standard-schema';
import type { AnyTopicDef } from '../contracts/topic';
import type { AppendId } from '../engine/types';
import type { Window } from './pacing';

/**
 * One isolate's bus connection, as the broker sees it. The bus worker wraps a
 * `MessagePort`; tests use in-memory ports.
 *
 * @internal
 */
export interface BusPort {
  post(msg: BusToIsolate): void;
  /** Sets the handler for messages from the isolate. */
  onMessage(handler: (msg: unknown) => void): void;
  close(): void;
}

/**
 * Timer functions, injectable for tests.
 *
 * @internal
 */
export type Timers = {
  set(fn: () => void, ms: number): void;
};

export type Topic = {
  def: AnyTopicDef;
  maxBytes: number;
  queue: Pending[];
  /**
   * Set while the topic seeds from an older one (ADR 0003, decision 18): its
   * publishes wait in `queue`, and subscribes wait here, until the seed ends.
   */
  seeding: HeldSubscribe[] | undefined;
  /** Where the records a seed copied on this bus end; `undefined` without one. */
  seededTo?: number;
  /** Records appended since the broker started, and their estimated bytes. */
  records: number;
  bytes: number;
};

/** Messages counted on one port: the ones the bus sends and receives most. */
export type PortCounts = {
  deliver: number;
  publish: number;
  publishes: number;
  result: number;
  results: number;
};

export const newCounts = (): PortCounts => ({
  deliver: 0,
  publish: 0,
  publishes: 0,
  result: 0,
  results: 0,
});

/** What a schema said, read once into an object of the bus's own (`validate`). */
export type Validated = { value: unknown } | { issues: Issue[] } | { thrown: unknown };

/** A subscribe to a seeding topic, answered when the seed ends. */
export type HeldSubscribe = {
  conn: Connection;
  from: unknown;
  group: unknown;
  resent: unknown;
  reply: (r: CallResult) => void;
};

/** A publish waiting for its (possibly async) validation, in publish order per topic. */
export type Pending = {
  producer: string;
  /** The producer's pool when it published: it can be gone by the time the record is appended. */
  pool: string | undefined;
  /** Estimated size of the published value. */
  bytes: number;
  key: string | undefined;
  req: { from: Connection; id: string; timeoutMs: number; via?: RequestVia } | undefined;
  /** A record `follow` forwards keeps its source's `ts`; publishes get the time of append. */
  ts?: number;
  /** The publisher's `(epoch, seq)`, for deduplicating re-sends on persistent topics. */
  id?: AppendId;
  done: boolean;
  result: Validated | undefined;
  settle: (r: CallResult) => void;
};

/** A request record waiting for its first reply (design §6.3). */
export type Request = {
  /**
   * Undefined for a request an earlier bus wrote, delivered again after a
   * restart before its caller re-sent it (ADR 0007, step 5).
   */
  caller: Connection | undefined;
  id: string;
  /** Isolates the record was delivered to: only they may reply. */
  recipients: Set<string>;
  done: boolean;
  /** The answer for a caller that hasn't re-sent its request yet. */
  held?: CallResult | undefined;
  /** The timeout that forgets this request; an earlier one no longer does. */
  timer: object;
};

/** One isolate's subscription to one topic, on its own or as a group member. */
export type Subscription = {
  conn: Connection;
  topic: string;
  group: Group | undefined;
  /** Next offset to read from the log (own subscriptions; a group keeps its own). */
  cursor: number;
  /** Records that may still be delivered before the next commit. */
  credit: number;
  /**
   * Records delivered to this isolate and not yet committed, with the `seq`
   * of the delivery each went out in. Ascending by offset, except in a
   * group, where a redelivered record can follow higher ones.
   */
  unacked: Delivered[];
  /**
   * The highest offset appended to the topic during this subscription by
   * anyone but its own isolate and its pool, -1 for none: whether a suspended
   * isolate missed a record (ADR 0001). What they publish doesn't count: a
   * pool falls asleep as a whole, so its members' state, published while they
   * shut down, would wake it again each time.
   */
  other: number;
  /**
   * For `Delivery.missed` in a group, where records aren't committed in order:
   * the topic's head at the subscribe, and what its own isolate and its pool
   * have appended since, down to the first record the group hasn't finished.
   */
  since: number;
  own: Set<number>;
  /** `deliver`s sent on this subscription: the last one's `seq` (ADR 0016, point 10). */
  seq: number;
  /** A pump is queued for the next microtask. */
  scheduled: boolean;
  /** Adaptive delivery's window (own subscriptions; a group keeps its own). */
  win: Window;
  /** The delivery counter: `deliver`s sent, and the records in them (a group member counts in its group). */
  tally: Tally;
};

/** Plain counters behind `BusMetrics`' deliveries a second and records per delivery. */
export type Tally = { deliveries: number; records: number };

/** A delivered record's offset, the `seq` of the delivery it went out in, and its place in it. */
export type Delivered = { offset: number; seq: number; i: number };

/**
 * Subscribers sharing a group name on a topic: each record goes to one
 * member, by hash of key (round-robin when keyless), so per-key order holds
 * while membership is stable. Offsets belong to the group.
 */
export type Group = {
  topic: string;
  name: string;
  consumer: string;
  cursor: number;
  /** Sorted by isolate id, so the key → member mapping is deterministic. */
  members: Subscription[];
  /** The group's delivery counter, kept across member changes. */
  tally: Tally;
  rr: number;
  /**
   * Delivered and not yet committed, ascending. `member` is unset while
   * waiting for redelivery; `seq` is that of the delivery it last went out
   * in, to its current member.
   */
  unacked: { offset: number; member: Subscription | undefined; seq: number; i: number }[];
  /** Offsets a departed member left uncommitted, delivered again before anything new. */
  redeliver: number[];
  scheduled: boolean;
  /** Adaptive delivery's window, shared by the members. */
  win: Window;
};

export type Connection = {
  isolateId: string;
  grants: Grants;
  port: BusPort;
  subs: Map<string, Subscription>;
  /** Messages by type, for the metrics. */
  counts: PortCounts;
  /** Topics already warned about in dev for a repeated subscribe, so each warns once. */
  warned: Set<string>;
  /** Set when attached after a bus restart: memory topics not yet reset on this connection. */
  reset: Set<string> | undefined;
  /**
   * Set when attached after a bus restart: memory topics not yet watched on
   * this connection, whose `have` names records of the bus that lost them.
   */
  rewatch: Set<string> | undefined;
  /**
   * A `kernel.request`'s caller (ADR 0018): not attached, answered through
   * the control port, and alive as long as the bus is.
   */
  host?: true;
  /** A pool member's pool and instance token (ADR 0023, point 36). */
  pool?: string;
  token?: string;
  /** Set on a pool's hub connection (point 35). */
  hub?: true;
};

/** What an isolate's message carries, by its type. */
export type Message<T extends IsolateToBus['t']> = Extract<IsolateToBus, { t: T }>['p'];
/** Answers a message, if it asked for an answer. */
export type Reply = (r: CallResult) => void;

/** Producer id for records the host publishes through `kernel.publish`. */
export const HOST_PRODUCER = 'host';
/** Producer id for records the kernel publishes to system topics. */
export const KERNEL_PRODUCER = 'kernel';
/** Requests are forgotten after this long when the caller gives no timeout. */
export const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;

export const isObject = (x: unknown): x is Record<string, unknown> =>
  typeof x === 'object' && x !== null && !Array.isArray(x);

export const fail = (code: ErrorCode, message: string, extra?: Partial<CallError>): CallResult => ({
  ok: false,
  error: { code, message, ...extra },
});

export const isStartPosition = (x: unknown): x is StartPosition =>
  x === 'latest' || x === 'earliest' || x === 'committed';

export const hasTopic = (p: unknown): boolean =>
  typeof p === 'object' && p !== null && 'topic' in p && typeof p.topic === 'string';

export const isOffset = (x: unknown): x is number =>
  typeof x === 'number' && Number.isInteger(x) && x >= 0;

/** A commit's `seq`: a non-negative integer, 0 before any delivery is settled whole. */
export const isSeq: (x: unknown) => x is number = isOffset;

export const isWatchKey = (x: unknown): x is WatchKey => x === null || typeof x === 'string';

export const isHave = (x: unknown): x is [WatchKey, number] =>
  Array.isArray(x) && x.length === 2 && isWatchKey(x[0]) && isOffset(x[1]);

/** FNV-1a: a small, stable string hash for key → group member. */
export function hash(s: string): number {
  let h = 0x81_1c_9d_c5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01_00_01_93);
  }
  return h >>> 0;
}

export const reqKey = (topic: string, offset: number): string => `${topic}\u0000${offset}`;

/** The issues as plain data, whatever the schema put in them, so that the answer can be sent. */
const issuesOf = (issues: ReadonlyArray<StandardSchemaV1.Issue>): Issue[] =>
  toIssues(issues).map(({ message, path }) => ({
    message: textOf(message),
    path: path.map((k) => (typeof k === 'number' ? k : textOf(k))),
  }));

/**
 * Reads a schema's result here and nowhere else: reading it can run the
 * schema's code (a getter, a proxy), which can throw, and a promise that
 * settles with it would look for a `then` on it.
 */
const read = (r: StandardSchemaV1.Result<unknown>): Validated => {
  try {
    if (!r) return { thrown: 'no result' };
    return r.issues ? { issues: issuesOf(r.issues) } : { value: r.value };
  } catch (thrown) {
    return { thrown };
  }
};

/** Runs a Standard Schema, turning a throw, a rejection or an unreadable result into a result. */
export function validate(schema: StandardSchemaV1, value: unknown): Validated | Promise<Validated> {
  try {
    const r = schema['~standard'].validate(value);
    // `instanceof` throws for a revoked proxy.
    if (r instanceof Promise) return r.then(read, (thrown: unknown): Validated => ({ thrown }));
    return read(r);
  } catch (thrown) {
    return { thrown };
  }
}
