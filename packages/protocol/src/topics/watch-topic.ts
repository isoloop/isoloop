/*
 * What the watches of one topic hold, and the rules over it that need nothing
 * else (ADR 0023). watches.ts has the client that uses them.
 */
import type { CallResult } from '../errors/errors';
import type { BusToIsolate, IsolateToBus, WatchKey } from '../messages/bus';

/** `bus.watch`'s options. @experimental */
export type WatchOptions = {
  /**
   * Watch only these keys; `null` is the key of records with no key. Default:
   * every key the topic retains.
   */
  keys?: readonly (string | null)[];
};

/**
 * Called with each view of a watched topic: `view` holds the current value
 * per key the watch reads, `changed` the keys added, updated or cleared since
 * the last call. Treat both as read-only; with the kernel's `dev: true`, and
 * always in a pool, the values are frozen deeply, so a change throws in
 * strict code. Only plain
 * objects and arrays are frozen, including the plain objects and arrays a
 * `Map` or `Set` holds, keys included: the `Map` or `Set` itself still changes
 * through `set`, `add`, `delete` and `clear`. Typed arrays, `ArrayBuffer`, `Date`, `RegExp` and other
 * objects are not frozen, nor is an `Error`: what its `cause` holds is frozen
 * only if the value also reaches it through a plain object, an array, a `Map`
 * or a `Set`. The next view waits until this returns, or until its promise
 * settles.
 * @experimental
 */
export type OnView<Out> = (
  view: ReadonlyMap<string | null, Out>,
  changed: ReadonlySet<string | null>,
) => void | Promise<void>;

/**
 * A pool member as the hub knows it, compared by identity: one instance of a
 * member (its token or its life), never only its name. @internal
 */
export type WatchMember = object | string | number;

export type Local = {
  keys: ReadonlySet<WatchKey> | undefined;
  onView: OnView<unknown>;
  /** Called once already: later calls carry only changed keys. */
  primed: boolean;
  /** Its member; `undefined` for the connection's one implicit member. */
  member: WatchMember | undefined;
};

/** One member's local watches on one topic. */
export type Group = {
  member: WatchMember | undefined;
  locals: Set<Local>;
  /** Settles when the group's current call settles, or the member leaves; `undefined` while idle. */
  busy: Promise<void> | undefined;
  release: (() => void) | undefined;
  /** Keys changed while it was busy: what it gets in one view when it's done. */
  pending: Set<WatchKey> | undefined;
};

/** Every key. */
export const ALL = 'all';

/** A view to hand to the local watches, in order. */
export type Item = {
  changed: Set<WatchKey>;
  /** The `vseq` to confirm once it's settled; `undefined` for none. */
  vseq: number | undefined;
  burst: boolean;
  /** The watch it belongs to: a `seen` for a replaced one is never sent. */
  gen: number;
};

export type Watched = {
  topic: string;
  locals: Set<Local>;
  /** The locals by member; the implicit member is `undefined`. */
  groups: Map<WatchMember | undefined, Group>;
  /** The keys each member's accepted `join` covers. */
  joined: Map<WatchMember, ReadonlySet<WatchKey> | typeof ALL>;
  /** Keys of members that left, kept in the union until their grace ends. */
  lingering: Map<object, ReadonlySet<WatchKey> | undefined>;
  /** The values held, per key, with the version the bus sent. */
  values: Map<WatchKey, { version: number; value: unknown }>;
  /** The keys of the last `watch` sent; `undefined` for every key. */
  wire: ReadonlySet<WatchKey> | undefined;
  /** Counts the `watch` messages sent on this topic and port. */
  gen: number;
  /** `watch` messages sent whose first view hasn't come: views before it belong to the one replaced. */
  owed: number;
  /** The first snapshot has been handed over: a new local watch can be primed at once. */
  snapped: boolean;
  /** Keys changed by the parts of a snapshot so far. */
  parts: Set<WatchKey> | undefined;
  queue: Item[];
  running: boolean;
  lastViewAt: number | undefined;
  /** When the topic's last `seen` went out, for the burst rule. */
  seenAt: number | undefined;
  rewatchQueued: boolean;
  /** Joins sent and not answered yet: the topic stays while one may still add a local. */
  pending: number;
};

/**
 * What a pool's hub passes in for its members. Without it,
 * a member's watch is served at once and nothing is billed. @internal
 */
export type WatchMemberHooks = {
  /** Sends a member's `join` with its keys on the topic (`undefined`: every key); resolves with the bus's answer. */
  join?: (member: WatchMember, topic: string, keys: WatchKey[] | undefined) => Promise<CallResult>;
  /** Sends a member's `leave` for the topic. */
  leave?: (member: WatchMember, topic: string) => void;
  /** Called while a view is applied: the members whose keys it changed share the time (ADR 0017). */
  report?: (members: readonly WatchMember[]) => void;
  /** Runs a member's `onView` in that member's frame, so it's billed to it. */
  run?: <T>(member: WatchMember, fn: () => T) => T;
};

/** What a watch book needs from its connection. @internal */
export type WatchesOptions = {
  send: (msg: IsolateToBus) => void;
  call: (msg: IsolateToBus) => Promise<CallResult>;
  now: () => number;
  /** An error, with the member it belongs to; no member for the implicit one or the whole connection. */
  onError: (err: unknown, member?: WatchMember) => void;
  /**
   * `KernelConfig.bus.commitIntervalMs`: a view less than this after the one
   * before is a burst, as is one less than a frame (16 ms, or this interval
   * if shorter) after the topic's last `seen` went out.
   */
  intervalMs: number;
  /** Sends pending commits and `seen` now: the burst rule. */
  flushNow: () => void;
  /** Sends pending `seen` with the next `commits`, within one interval. */
  flushSoon: () => void;
  /**
   * A view counts as a delivery for the idle report: called with no member
   * when a view comes for the implicit member, with a member when a view
   * called that member's `onView`.
   */
  delivered: (member?: WatchMember) => void;
  /** A pool hub's hooks for its members. Default: none. */
  members?: WatchMemberHooks;
  /**
   * Called on each value as a view is applied, before any `onView` sees it:
   * the dev freeze, passed in so this module doesn't import it.
   * Default: none.
   */
  freeze?: (value: unknown) => void;
};

/** One connection's watches: `bus.watch` on an isolate, `kernel.watch` on the host. @internal */
export type Watches = {
  /** A local watch; `member` names the pool member it belongs to (a hub only). */
  watch<Out>(
    topic: string,
    onView: OnView<Out>,
    opts?: WatchOptions,
    member?: WatchMember,
  ): () => void;
  /**
   * A member's life ended: its local watches go, any view waiting
   * for it counts as settled, and with `leave` its `leave` goes out per topic
   * (not when it's suspended).
   */
  endMember(member: WatchMember, opts: { leave: boolean }): void;
  /** Whether a member has a local watch on any topic: an error for the connection as a whole goes to those (point 43). */
  watching(member: WatchMember): boolean;
  receive(msg: Extract<BusToIsolate, { t: 'view' }>): void;
  /** A bus restart: every topic is watched again on the new port, with `have`. */
  reattach(): void;
  /** `seen` not yet sent, cleared: for the next `commits`. */
  takeSeen(): { topic: string; vseq: number }[];
};

export function unionOf(w: Watched): ReadonlySet<WatchKey> | undefined {
  const union = new Set<WatchKey>();
  for (const l of w.locals) {
    if (!l.keys) return undefined;
    for (const k of l.keys) union.add(k);
  }
  for (const keys of w.lingering.values()) {
    if (!keys) return undefined;
    for (const k of keys) union.add(k);
  }
  return union;
}

export function viewFor(w: Watched, l: Local): Map<WatchKey, unknown> {
  const view = new Map<WatchKey, unknown>();
  if (l.keys) {
    for (const k of l.keys) {
      const v = w.values.get(k);
      if (v) view.set(k, v.value);
    }
  } else {
    for (const [k, v] of w.values) view.set(k, v.value);
  }
  return view;
}

/** A topic's watch state before its first local. */
export function newWatched(topic: string): Watched {
  return {
    topic,
    locals: new Set(),
    groups: new Map(),
    joined: new Map(),
    lingering: new Map(),
    values: new Map(),
    wire: undefined,
    gen: 0,
    owed: 0,
    snapped: false,
    parts: undefined,
    queue: [],
    running: false,
    lastViewAt: undefined,
    seenAt: undefined,
    rewatchQueued: false,
    pending: 0,
  };
}

/** The keys these locals read together; `undefined` when one reads every key. */
export function keysOf(locals: Iterable<Local>): ReadonlySet<WatchKey> | undefined {
  const keys = new Set<WatchKey>();
  for (const l of locals) {
    if (!l.keys) return undefined;
    for (const k of l.keys) keys.add(k);
  }
  return keys;
}

/** True when a view with these changes calls one of the group's watches. */
export function reads(g: Group, changed: ReadonlySet<WatchKey>): boolean {
  for (const l of g.locals) {
    if (!l.primed) return true;
    if (!l.keys) {
      if (changed.size > 0) return true;
      continue;
    }
    for (const k of changed) if (l.keys.has(k)) return true;
  }
  return false;
}

/** Waits for `p`, at most `ms`. */
export async function within(p: Promise<unknown>, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    p,
    new Promise<void>((r) => {
      timer = setTimeout(r, ms);
    }),
  ]);
  clearTimeout(timer);
}

/** Two key sets with the same keys; `undefined` is every key. */
export function sameKeys(
  a: ReadonlySet<WatchKey> | undefined,
  b: ReadonlySet<WatchKey> | undefined,
): boolean {
  if (!a || !b) return a === b;
  if (a.size !== b.size) return false;
  for (const k of a) if (!b.has(k)) return false;
  return true;
}

/** True for anything with a `then` method. @internal */
export function isThenable(x: unknown): x is PromiseLike<unknown> {
  return (
    (typeof x === 'object' || typeof x === 'function') &&
    x !== null &&
    typeof (x as { then?: unknown }).then === 'function'
  );
}
