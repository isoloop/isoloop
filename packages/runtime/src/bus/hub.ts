/*
 * A pool worker's hub (ADR 0023, points 35 to 44): one bus connection for the
 * worker's watches, so a view crosses to the worker once whatever the number
 * of members reading it.
 *
 * - Each member instance is a member of the shared watch code, compared by
 *   identity: a restarted member under the same name is a new one, with a new
 *   token (point 36). Its watches are served once the bus accepts its `join`.
 * - Every value is frozen as it's applied (point 40): members share this
 *   realm, so one member's mutation would show in the others.
 * - The time spent applying a view is split among the members whose keys it
 *   changed, and each member's `onView` runs in that member's frame (point 41).
 * - A view counts as a delivery only for the members whose `onView` it called,
 *   and a member's errors go to that member (points 41 and 43).
 */
import {
  deepFreeze,
  isBusToIsolate,
  type CallResult,
  type IsolateToBus,
  type OnView,
  type WatchOptions,
} from '@isoloop/protocol';
import {
  createWatchConnection,
  type WatchConnection,
  type WatchMember,
} from '@isoloop/protocol/watches';
import type { Busy, Life, MemberKey } from '../pools/busy';

/** One member instance, as its hub knows it. */
export type HubMember = {
  /** Its isolate id, `member` in `join` and `leave`. */
  readonly isolateId: string;
  /** This instance's token from `init`. */
  readonly token: string;
  /** Its key for busy time. */
  readonly key: MemberKey;
  /** This instance's life. */
  readonly life: Life;
  /** A view called its `onView`: it counts as a delivery for the idle report. */
  delivered(): void;
  /** An error that belongs to this member's watches. */
  onError(err: unknown): void;
};

/** `ctx.bus.watch` for one member, through the hub. */
export type HubWatch = (topic: string, onView: OnView<unknown>, opts?: WatchOptions) => () => void;

/** A pool worker's hub. */
export type PoolHub = {
  /** Feeds a message from the hub's port. */
  receive(msg: unknown): void;
  /** The hub's port: the first one, or a new one after a bus restart. */
  attach(port: MessagePort, reattach: boolean): void;
  /** A member instance's watch function. */
  member(m: HubMember): HubWatch;
  /** A member instance's joins the bus hasn't answered: calls in flight for its idle report. */
  unanswered(m: HubMember): number;
  /** A member instance ended: its watches go, with `leave` unless it was suspended. */
  end(m: HubMember, leave: boolean): void;
};

export type PoolHubOptions = {
  busy: Busy;
  /** `KernelConfig.bus.commitIntervalMs`. */
  intervalMs: number;
  now?: () => number;
};

/** Makes a pool worker's hub. */
export function createPoolHub(o: PoolHubOptions): PoolHub {
  /** The live member instances, by themselves: the shared code knows them only as `WatchMember`. */
  const members = new Map<WatchMember, HubMember>();
  const asMember = (x: WatchMember | undefined): HubMember | undefined =>
    x === undefined ? undefined : members.get(x);

  /**
   * Joins the bus hasn't answered yet. A bus restart drops the old port's
   * calls unanswered, and the shared code re-sends only accepted joins, so
   * these go again on the new port, before the watches (point 44). The old
   * call never answers: `bind` forgets its id, and the worker reads only the
   * current port. Settling twice would do nothing anyway.
   */
  type Unanswered = { member: HubMember; msg: IsolateToBus; settle: (r: CallResult) => void };
  const inFlight = new Set<Unanswered>();
  const ask = (e: Unanswered): void => {
    void conn.call(e.msg).then((r) => {
      inFlight.delete(e);
      e.settle(r);
    });
  };

  const conn: WatchConnection = createWatchConnection({
    intervalMs: o.intervalMs,
    now: o.now ?? (() => performance.now()),
    idPrefix: 'h',
    // Always in a pool: members share this realm (point 40).
    freeze: deepFreeze,
    onError(err, member) {
      const m = asMember(member);
      if (m) {
        m.onError(err);
        return;
      }
      // The hub's own: every member with a watch hears it (point 43).
      for (const each of members.values()) if (conn.watches.watching(each)) each.onError(err);
    },
    delivered(member) {
      asMember(member)?.delivered();
    },
    members: {
      join(member, topic, keys) {
        const m = asMember(member);
        if (!m) return Promise.resolve<CallResult>({ ok: true, value: null });
        const msg: IsolateToBus = {
          v: 1,
          t: 'join',
          p: {
            member: m.isolateId,
            token: m.token,
            topic,
            ...(keys === undefined ? {} : { keys }),
          },
        };
        return new Promise<CallResult>((settle) => {
          const e = { member: m, msg, settle };
          inFlight.add(e);
          ask(e);
        });
      },
      leave(member, topic) {
        const m = asMember(member);
        if (!m) return;
        conn.send({ v: 1, t: 'leave', p: { member: m.isolateId, token: m.token, topic } });
      },
      report(readers) {
        for (const r of readers) {
          const m = asMember(r);
          if (m) o.busy.report(m.key, m.life);
        }
      },
      run(member, fn) {
        const m = asMember(member);
        if (!m) return fn();
        return o.busy.run(o.busy.of(m.key, m.life), fn, undefined, []);
      },
    },
  });

  return {
    receive(msg) {
      if (isBusToIsolate(msg)) conn.receive(msg);
    },
    attach(port, reattach) {
      conn.bind(port);
      if (!reattach) return;
      // The new bus has lost the members and the watches: joins first (the
      // unanswered ones, then the accepted ones), then each topic again with
      // `have` (point 44).
      for (const e of inFlight) ask(e);
      conn.watches.reattach();
    },
    member(m) {
      members.set(m, m);
      return (topic, onView, opts) => conn.watches.watch(topic, onView, opts, m);
    },
    unanswered(m) {
      let n = 0;
      for (const e of inFlight) if (e.member === m) n++;
      return n;
    },
    end(m, leave) {
      if (!members.has(m)) return;
      // While it's still known, so its `leave` can name it.
      conn.watches.endMember(m, { leave });
      members.delete(m);
      // Its joins still unanswered aren't sent again after a bus restart; the
      // shared code has cancelled them, so this answer serves nothing.
      for (const e of inFlight) {
        if (e.member !== m) continue;
        inFlight.delete(e);
        e.settle({ ok: false, error: { code: 'not_found', message: `${m.isolateId} ended` } });
      }
    },
  };
}
