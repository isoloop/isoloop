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
import type { IsolateToBus, WatchKey } from '../messages/bus';
import {
  ALL,
  isThenable,
  keysOf,
  newWatched,
  reads,
  sameKeys,
  unionOf,
  viewFor,
  within,
  type Group,
  type Item,
  type Local,
  type OnView,
  type WatchMember,
  type Watched,
  type Watches,
  type WatchesOptions,
} from './watch-topic';

/** How long a pool's hub waits for a member to settle a view. @internal */
export const MEMBER_DEADLINE_MS = 100;
/** How long a member's keys stay in the union after it leaves. @internal */
export const LEAVE_GRACE_MS = 5_000;
/**
 * A view less than this many ms after the topic's last `seen` went out is a
 * burst: the bus had it waiting. One frame; capped at the commit interval.
 */
const FRAME_MS = 16;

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
