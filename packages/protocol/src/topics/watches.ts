/*
 * Watches (ADR 0023): `ctx.bus.watch` and `kernel.watch`, the current value
 * per key rather than the stream. Shared by the isolate's bus client and the
 * host's own bus connection (point 31), as the committer is, so both sides
 * follow the same rules.
 *
 * - Every local watch on a topic shares one bus watch per port, on the union
 *   of their keys, or every key when any of them is unfiltered (point 11).
 *   Each `onView` gets only its own keys.
 * - A view is applied when it arrives. A snapshot comes in parts; the parts
 *   with `more` are applied and wait, and `onView` runs once, after the part
 *   without it (points 13 and 18).
 * - Once every local `onView` has settled, the view's `seen` goes out: at once
 *   when the view is a burst, otherwise in the next `commits` (points 21 and
 *   22). A view is a burst when it came less than one commit interval after
 *   the one before, or less than one frame (`FRAME_MS`, 16 ms, or the commit
 *   interval if that is shorter) after the topic's last `seen` went out: the
 *   bus had it waiting for that `seen`. A view exactly 16 ms after it isn't
 *   one. Without the second test, a burst whose second view came one interval
 *   late stayed at one view per interval to its end.
 * - A change in the union of keys sends a new `watch`, with `have`. The bus
 *   numbers the new watch's views from 1 again, so the topic's `seen` not yet
 *   sent is dropped first, and views of the replaced watch still on their
 *   way are applied but never confirmed (point 13, amended 2026-11-27).
 * - After a bus restart every topic is watched again with `have`. A memory
 *   topic the restart lost comes back as a full snapshot, which clears what
 *   it no longer has (point 23).
 *
 * A pool's hub (points 35 to 43) runs one of these for all its members: each
 * local watch then belongs to a member, and the watches of one member on a
 * topic form a group. An isolate in its own worker and the host have one
 * implicit group, so for them nothing above changes.
 * - A member's watch is served only once its `join` is accepted; a refused
 *   one goes to that member's `onError` (points 37 and 38).
 * - A view waits for each member it called, at most `MEMBER_DEADLINE_MS`. A
 *   member still busy is skipped: its changes are merged, and it gets them in
 *   one view when it's done. When every member the view is for is busy, the
 *   view waits for the first of them, also at most the deadline (point 39).
 * - After a member leaves, its keys stay in the union for `LEAVE_GRACE_MS`;
 *   a view read by no member meanwhile is settled with the next `commits`
 *   (point 38).
 * - `delivered`, `onError` and busy time go to the member they belong to
 *   (points 41 and 43).
 */
import { BusError } from '../errors/bus-error';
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

/** How long a pool's hub waits for a member to settle a view. @internal */
export const MEMBER_DEADLINE_MS = 100;
/** How long a member's keys stay in the union after it leaves. @internal */
export const LEAVE_GRACE_MS = 5_000;
/**
 * A view less than this many ms after the topic's last `seen` went out is a
 * burst: the bus had it waiting. One frame; capped at the commit interval.
 */
const FRAME_MS = 16;

type Local = {
  keys: ReadonlySet<WatchKey> | undefined;
  onView: OnView<unknown>;
  /** Called once already: later calls carry only changed keys. */
  primed: boolean;
  /** Its member; `undefined` for the connection's one implicit member. */
  member: WatchMember | undefined;
};

/** One member's local watches on one topic. */
type Group = {
  member: WatchMember | undefined;
  locals: Set<Local>;
  /** Settles when the group's current call settles, or the member leaves; `undefined` while idle. */
  busy: Promise<void> | undefined;
  release: (() => void) | undefined;
  /** Keys changed while it was busy: what it gets in one view when it's done. */
  pending: Set<WatchKey> | undefined;
};

/** Every key. */
const ALL = 'all';

/** A view to hand to the local watches, in order. */
type Item = {
  changed: Set<WatchKey>;
  /** The `vseq` to confirm once it's settled; `undefined` for none. */
  vseq: number | undefined;
  burst: boolean;
  /** The watch it belongs to: a `seen` for a replaced one is never sent. */
  gen: number;
};

type Watched = {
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

/** Makes the watches of one bus connection. @internal */
export function createWatches(o: WatchesOptions): Watches {
  const topics = new Map<string, Watched>();
  /** The highest settled view per topic, not yet sent. */
  const seen = new Map<string, number>();
  /**
   * Each member's joins not answered yet: ending the member cancels them,
   * with whether a late acceptance is taken back with `leave`.
   */
  const pendingOf = new Map<WatchMember, Set<(leave: boolean) => void>>();

  const unionOf = (w: Watched): ReadonlySet<WatchKey> | undefined => {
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
  };

  const sendWatch = (w: Watched): void => {
    const union = unionOf(w);
    w.wire = union;
    // Keys no longer watched won't be updated: they leave the view.
    if (union) for (const k of w.values.keys()) if (!union.has(k)) w.values.delete(k);
    const gen = ++w.gen;
    w.owed++;
    // The new watch numbers its views from 1 again: a `seen` still pending
    // could confirm the wrong one.
    seen.delete(w.topic);
    // The burst clocks (`lastViewAt`, `seenAt`) belong to the topic on this
    // port, not to one `watch`: they stay, so a burst keeps its pace while
    // the keys change. Only `reattach`, a new port, clears them.
    const p: Extract<IsolateToBus, { t: 'watch' }>['p'] = { topic: w.topic };
    if (union) p.keys = [...union];
    if (w.values.size > 0) p.have = [...w.values].map(([k, v]) => [k, v.version]);
    void o.call({ v: 1, t: 'watch', p }).then((r) => {
      if (r.ok) return;
      // Refused: the bus kept the watch it had, if any, and sends no view for this one.
      if (topics.get(w.topic) === w && w.gen === gen) w.owed = Math.max(0, w.owed - 1);
      o.onError(new BusError(r.error));
    });
  };

  /** Sends one `watch` for the changes of this task: mounts and unmounts come in groups. */
  const rewatchSoon = (w: Watched): void => {
    if (w.rewatchQueued) return;
    w.rewatchQueued = true;
    queueMicrotask(() => {
      w.rewatchQueued = false;
      if (topics.get(w.topic) !== w || w.locals.size === 0) return;
      if (w.gen === 0 || !sameKeys(unionOf(w), w.wire)) sendWatch(w);
    });
  };

  const viewFor = (w: Watched, l: Local): Map<WatchKey, unknown> => {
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
  };

  const settle = (w: Watched, item: Item, burst: boolean): void => {
    if (item.vseq === undefined || topics.get(w.topic) !== w || item.gen !== w.gen) return;
    seen.set(w.topic, Math.max(seen.get(w.topic) ?? 0, item.vseq));
    if (burst) o.flushNow();
    else o.flushSoon();
  };

  const run = (
    l: Local,
    view: Map<WatchKey, unknown>,
    changed: Set<WatchKey>,
  ): PromiseLike<unknown>[] => {
    const member = l.member;
    try {
      const call = (): void | Promise<void> => l.onView(view, changed);
      const done = member !== undefined && o.members?.run ? o.members.run(member, call) : call();
      if (isThenable(done)) {
        return [
          done.then(undefined, (err: unknown) => {
            o.onError(err, member);
          }),
        ];
      }
    } catch (err) {
      o.onError(err, member);
    }
    return [];
  };

  /** Calls the group's watches that the changes concern; returns what to wait for. */
  const callGroup = (w: Watched, g: Group, base: ReadonlySet<WatchKey>): PromiseLike<unknown>[] => {
    const waits: PromiseLike<unknown>[] = [];
    let called = false;
    for (const l of g.locals) {
      let changed: Set<WatchKey>;
      if (l.keys) {
        changed = new Set();
        for (const k of base) if (l.keys.has(k)) changed.add(k);
      } else {
        changed = new Set(base);
      }
      if (!l.primed) {
        l.primed = true;
        // The first call has every key it holds.
        const view = viewFor(w, l);
        for (const k of view.keys()) changed.add(k);
        called = true;
        waits.push(...run(l, view, changed));
      } else if (changed.size > 0) {
        called = true;
        waits.push(...run(l, viewFor(w, l), changed));
      }
    }
    if (called && g.member !== undefined) o.delivered(g.member);
    return waits;
  };

  /** Calls a group; while what it returned is pending, the group is busy. */
  const begin = (
    w: Watched,
    g: Group,
    changed: ReadonlySet<WatchKey>,
  ): Promise<void> | undefined => {
    const waits = callGroup(w, g, changed);
    if (waits.length === 0) return undefined;
    // Settles when its calls do, or earlier through `release` (the member left).
    const done = new Promise<void>((resolve) => {
      g.release = resolve;
      void Promise.allSettled(waits).then(() => {
        resolve();
      });
    });
    g.busy = done;
    // Registered before the drain waits on it, so it runs first: the group is
    // idle again by the time the drain goes on.
    void done.then(() => {
      if (g.busy !== done) return;
      g.busy = undefined;
      g.release = undefined;
      catchUp(w, g);
    });
    return done;
  };

  /** A group skipped while busy gets every key that changed meanwhile, in one view. */
  const catchUp = (w: Watched, g: Group): void => {
    const pending = g.pending;
    g.pending = undefined;
    if (!pending || topics.get(w.topic) !== w || w.groups.get(g.member) !== g) return;
    if (reads(g, pending)) void begin(w, g, pending);
  };

  const drain = async (w: Watched): Promise<void> => {
    if (w.running) return;
    w.running = true;
    while (w.queue.length > 0 && topics.get(w.topic) === w) {
      const item = w.queue.shift();
      if (!item) break;
      // The implicit member is waited for in full (point 21); pool members at
      // most the deadline (point 39).
      const full: Promise<void>[] = [];
      const timed: Promise<void>[] = [];
      const busy: Promise<void>[] = [];
      let called = false;
      for (const g of w.groups.values()) {
        if (!reads(g, item.changed)) continue;
        if (g.busy) {
          // Skipped: it gets these keys when it's done.
          g.pending ??= new Set();
          for (const k of item.changed) g.pending.add(k);
          busy.push(g.busy);
          continue;
        }
        called = true;
        const done = begin(w, g, item.changed);
        if (done) (g.member === undefined ? full : timed).push(done);
      }
      // oxlint-disable-next-line no-await-in-loop -- one view at a time, in order, by design
      if (full.length > 0) await Promise.all(full);
      if (timed.length > 0) {
        // oxlint-disable-next-line no-await-in-loop -- one view at a time, in order, by design
        await within(Promise.all(timed), MEMBER_DEADLINE_MS);
      } else if (!called && busy.length > 0) {
        // Every member it's for is busy: wait for the first one, so the bus
        // doesn't send a view per record meanwhile, but no longer than the
        // deadline, so a member that never settles (a hidden page's visual
        // member) doesn't hold the views of the others behind this one.
        // oxlint-disable-next-line no-await-in-loop -- one view at a time, in order, by design
        await within(Promise.race(busy), MEMBER_DEADLINE_MS);
      }
      // A view no member reads (keys kept for a member that left) goes with
      // the next `commits`, not at once (point 38).
      const read = called || busy.length > 0 || w.lingering.size === 0;
      settle(w, item, item.burst && read);
    }
    w.running = false;
  };

  /** A local starts: at once from the values held when the bus watch covers it, else with a new `watch`. */
  const addLocal = (w: Watched, local: Local): void => {
    const before = w.gen === 0 ? undefined : w.wire;
    w.locals.add(local);
    let g = w.groups.get(local.member);
    if (!g) {
      g = {
        member: local.member,
        locals: new Set(),
        busy: undefined,
        release: undefined,
        pending: undefined,
      };
      w.groups.set(local.member, g);
    }
    g.locals.add(local);
    const ready = w.gen > 0 && w.snapped && sameKeys(unionOf(w), before);
    if (ready) {
      // The bus watch already covers its keys: it starts from the values held.
      w.queue.push({ changed: new Set(), vseq: undefined, burst: false, gen: w.gen });
      void drain(w);
    } else {
      rewatchSoon(w);
    }
  };

  /** The topic has no watch left: it's dropped, and the bus told. */
  const dropTopic = (w: Watched): void => {
    if (topics.get(w.topic) !== w || w.pending > 0) return;
    topics.delete(w.topic);
    seen.delete(w.topic);
    if (w.gen > 0) o.send({ v: 1, t: 'unwatch', p: { topic: w.topic } });
  };

  /** A member has no local left on the topic: `leave`, and its keys linger for the grace. */
  const memberGone = (
    w: Watched,
    g: Group,
    leave: boolean,
    keys: ReadonlySet<WatchKey> | undefined,
  ): void => {
    const member = g.member;
    if (w.groups.get(member) !== g) return;
    w.groups.delete(member);
    // A view waiting for it counts as settled at once (point 39).
    g.pending = undefined;
    const release = g.release;
    g.busy = undefined;
    g.release = undefined;
    release?.();
    if (member === undefined) return;
    w.joined.delete(member);
    if (leave) o.members?.leave?.(member, w.topic);
    if (w.locals.size === 0) return;
    const token = {};
    w.lingering.set(token, keys);
    setTimeout(() => {
      if (w.lingering.delete(token)) rewatchSoon(w);
    }, LEAVE_GRACE_MS);
  };

  /** A member's keys on a topic changed: its `join` says so again. */
  const rejoin = (w: Watched, g: Group): void => {
    const member = g.member;
    const join = o.members?.join;
    if (member === undefined || !join || !w.joined.has(member)) return;
    const keys = keysOf(g.locals);
    w.joined.set(member, keys ?? ALL);
    void join(member, w.topic, keys ? [...keys] : undefined);
  };

  /** Ends every local of a group: the member left the topic, or its life ended. */
  const endGroup = (w: Watched, g: Group, leave: boolean): void => {
    // Its keys linger: take them before the locals go.
    const keys = keysOf(g.locals);
    for (const l of g.locals) w.locals.delete(l);
    g.locals.clear();
    memberGone(w, g, leave, keys);
    if (w.locals.size === 0) dropTopic(w);
    else rewatchSoon(w);
  };

  return {
    watch(topic, onView, opts = {}, member) {
      let w = topics.get(topic);
      if (!w) {
        w = newWatched(topic);
        topics.set(topic, w);
      }
      const local: Local = {
        keys: opts.keys ? new Set(opts.keys) : undefined,
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the broker validated every value against the topic's schema
        onView: onView as OnView<unknown>,
        primed: false,
        member,
      };
      const mine = w;
      const join = o.members?.join;
      let cancelled = false;
      /** Cleared when the member ended while suspended: the bus keeps that join. */
      let leaveIfLate = true;
      const joined = member === undefined ? undefined : mine.joined.get(member);
      const covered =
        joined === ALL ||
        (joined !== undefined &&
          local.keys !== undefined &&
          [...local.keys].every((k) => joined.has(k)));
      if (member === undefined || !join || covered) {
        addLocal(mine, local);
      } else {
        // Served only once the bus accepts the member's join (point 37).
        const keys = keysOf([...(mine.groups.get(member)?.locals ?? []), local]);
        mine.pending++;
        const cancel = (leave: boolean): void => {
          cancelled = true;
          leaveIfLate = leave;
        };
        let mineNow = pendingOf.get(member);
        if (!mineNow) pendingOf.set(member, (mineNow = new Set()));
        mineNow.add(cancel);
        const pendingSet = mineNow;
        void join(member, topic, keys ? [...keys] : undefined).then((r) => {
          mine.pending--;
          pendingSet.delete(cancel);
          if (pendingSet.size === 0 && pendingOf.get(member) === pendingSet)
            pendingOf.delete(member);
          if (topics.get(topic) !== mine) return;
          if (!r.ok) {
            if (!cancelled) o.onError(new BusError(r.error), member);
            if (mine.locals.size === 0) dropTopic(mine);
            return;
          }
          if (cancelled) {
            // Accepted after it ended: the bus holds a join with nothing behind
            // it, taken back unless the member ended suspended (point 42).
            if (leaveIfLate && !mine.groups.has(member)) o.members?.leave?.(member, topic);
            if (mine.locals.size === 0) dropTopic(mine);
            return;
          }
          mine.joined.set(member, keys ?? ALL);
          addLocal(mine, local);
        });
      }
      return () => {
        cancelled = true;
        if (topics.get(topic) !== mine || !mine.locals.has(local)) return;
        const g = mine.groups.get(local.member);
        if (g && g.locals.size === 1 && local.member !== undefined) {
          // The member's last watch on the topic: it leaves (point 38).
          endGroup(mine, g, true);
          return;
        }
        mine.locals.delete(local);
        g?.locals.delete(local);
        if (g && g.locals.size === 0) memberGone(mine, g, true, undefined);
        else if (g) rejoin(mine, g);
        if (mine.locals.size > 0) {
          rewatchSoon(mine);
          return;
        }
        dropTopic(mine);
      };
    },

    watching(member) {
      for (const w of topics.values())
        if ((w.groups.get(member)?.locals.size ?? 0) > 0) return true;
      return false;
    },

    endMember(member, opts) {
      // Joins still on their way serve nothing once they're answered.
      for (const cancel of pendingOf.get(member) ?? []) cancel(opts.leave);
      pendingOf.delete(member);
      for (const w of topics.values()) {
        const g = w.groups.get(member);
        if (g) endGroup(w, g, opts.leave);
      }
    },

    receive(msg) {
      const w = topics.get(msg.p.topic);
      if (!w) return;
      // The implicit member's delivery comes with the view; a pool member's
      // when the view calls its `onView` (point 41).
      if (w.groups.has(undefined) || w.groups.size === 0) o.delivered();
      const t = o.now();
      if (msg.p.vseq === 1 && w.owed > 0) w.owed--;
      const current = w.owed === 0;
      const changed = w.parts ?? new Set<WatchKey>();
      for (const k of msg.p.cleared ?? []) if (w.values.delete(k)) changed.add(k);
      for (const v of msg.p.values) {
        if (w.wire && !w.wire.has(v.key)) continue;
        o.freeze?.(v.value);
        w.values.set(v.key, { version: v.version, value: v.value });
        changed.add(v.key);
      }
      // The work above is shared by the members it concerns (point 41).
      const report = o.members?.report;
      if (report) {
        const readers: WatchMember[] = [];
        for (const g of w.groups.values()) {
          if (g.member !== undefined && reads(g, changed)) readers.push(g.member);
        }
        if (readers.length > 0) report(readers);
      }
      if (msg.p.more) {
        w.parts = changed;
        return;
      }
      w.parts = undefined;
      const burst =
        o.intervalMs === 0 ||
        (w.lastViewAt !== undefined && t - w.lastViewAt < o.intervalMs) ||
        (w.seenAt !== undefined && t - w.seenAt < Math.min(FRAME_MS, o.intervalMs));
      w.lastViewAt = t;
      if (current) w.snapped = true;
      w.queue.push({ changed, vseq: current ? msg.p.vseq : undefined, burst, gen: w.gen });
      void drain(w);
    },

    reattach() {
      seen.clear();
      for (const w of topics.values()) {
        // The old port's views are gone with it.
        w.owed = 0;
        w.parts = undefined;
        w.lastViewAt = undefined;
        w.seenAt = undefined;
        if (w.locals.size === 0) continue;
        // The new bus has lost the members: their joins go first (point 44).
        const join = o.members?.join;
        if (join) {
          for (const [member, keys] of w.joined) {
            void join(member, w.topic, keys === ALL ? undefined : [...keys]).then((r) => {
              if (r.ok || topics.get(w.topic) !== w) return;
              o.onError(new BusError(r.error), member);
              const g = w.groups.get(member);
              if (g) endGroup(w, g, false);
            });
          }
        }
        sendWatch(w);
      }
    },

    takeSeen() {
      const out = [...seen].map(([topic, vseq]) => ({ topic, vseq }));
      const at = o.now();
      for (const topic of seen.keys()) {
        const w = topics.get(topic);
        if (w) w.seenAt = at;
      }
      seen.clear();
      return out;
    },
  };
}

/** A topic's watch state before its first local. */
function newWatched(topic: string): Watched {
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
function keysOf(locals: Iterable<Local>): ReadonlySet<WatchKey> | undefined {
  const keys = new Set<WatchKey>();
  for (const l of locals) {
    if (!l.keys) return undefined;
    for (const k of l.keys) keys.add(k);
  }
  return keys;
}

/** True when a view with these changes calls one of the group's watches. */
function reads(g: Group, changed: ReadonlySet<WatchKey>): boolean {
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
async function within(p: Promise<unknown>, ms: number): Promise<void> {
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
function sameKeys(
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
