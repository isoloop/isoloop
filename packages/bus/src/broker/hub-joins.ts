import { isSystemTopic, matchAny, type CallResult, type WatchKey } from '@isoloop/protocol';
import { fail, isObject, isWatchKey, type Connection, type Topic } from './connection';
import type { PoolBook } from './pools';
import type { Sleepers } from './sleepers';
import type { WatchBook } from './watch';

/** What the hubs' joins need from the broker. */
export type HubJoinsOptions = {
  topics: ReadonlyMap<string, Topic>;
  conns: ReadonlyMap<string, Connection>;
  pools: PoolBook;
  watches: WatchBook;
  sleepers: Sleepers;
};

/** Which members of a pool its hub watches for (ADR 0023, points 35 to 38, 42 and 48). */
export class HubJoins {
  readonly #topics: ReadonlyMap<string, Topic>;
  readonly #conns: ReadonlyMap<string, Connection>;
  readonly #pools: PoolBook;
  readonly #watches: WatchBook;
  readonly #sleepers: Sleepers;

  constructor(opts: HubJoinsOptions) {
    this.#topics = opts.topics;
    this.#conns = opts.conns;
    this.#pools = opts.pools;
    this.#watches = opts.watches;
    this.#sleepers = opts.sleepers;
  }

  /** The attached hub connection of `pool`, if any. */
  #hubConn(pool: string): Connection | undefined {
    const id = this.#pools.hubOf(pool);
    const c = id === undefined ? undefined : this.#conns.get(id);
    return c?.hub ? c : undefined;
  }

  /** A member is attached: answers the joins its hub sent before this (ADR 0023, point 36). */
  attached(conn: Connection): void {
    if (conn.pool !== undefined && conn.token !== undefined) {
      const hubConn = this.#hubConn(conn.pool);
      for (const h of this.#pools.takeHeld(conn.pool, conn.isolateId, conn.token)) {
        h.answer(
          hubConn
            ? this.#applyJoin(hubConn, conn, h.topic, h.keys)
            : fail('not_found', `pool "${conn.pool}" has no hub`),
        );
      }
    }
  }

  /**
   * A hub's `join` (point 36): applied now when its member instance is
   * attached, held until it is otherwise, refused for an instance already
   * detached. The answer may come later, at the member's `attach`.
   */
  join(hub: Connection, p: unknown, reply: (r: CallResult) => void): void {
    if (!hub.hub || hub.pool === undefined) {
      reply(fail('invalid', 'join comes only from a pool hub'));
      return;
    }
    if (!isObject(p)) {
      reply(fail('invalid', 'join needs a member, a token and a topic'));
      return;
    }
    const { member, token, topic, keys } = p;
    if (typeof member !== 'string' || typeof token !== 'string' || typeof topic !== 'string') {
      reply(fail('invalid', 'join needs a member, a token and a topic'));
      return;
    }
    if (keys !== undefined && !(Array.isArray(keys) && keys.every(isWatchKey))) {
      reply(fail('invalid', 'keys must be an array of strings or null'));
      return;
    }
    const pool = hub.pool;
    const keySet: ReadonlySet<WatchKey> | undefined = keys ? new Set(keys) : undefined;
    if (this.#pools.gone(pool, token)) {
      reply(fail('not_found', `isolate "${member}" is no longer attached`));
      return;
    }
    const mc = this.#conns.get(member);
    if (mc && mc.pool === pool && mc.token === token) {
      reply(this.#applyJoin(hub, mc, topic, keySet));
      return;
    }
    this.#pools.hold(pool, {
      member,
      token,
      topic,
      keys: keySet,
      answer: (r) => {
        if (this.#conns.get(hub.isolateId) === hub) reply(r);
      },
    });
  }

  /**
   * Checks a member's grant for `topic` and records its join (point 37). A
   * refused join leaves the topic's other members as they were; when none is
   * left, the hub's watch of the topic ends (point 38).
   */
  #applyJoin(
    hub: Connection,
    member: Connection,
    topic: string,
    keys: ReadonlySet<WatchKey> | undefined,
  ): CallResult {
    const pool = hub.pool ?? '';
    let refused: CallResult | undefined;
    if (!isSystemTopic(topic) && !matchAny(member.grants.subscribe, topic)) {
      refused = fail('forbidden', `no subscribe grant for ${topic}`);
    } else if (!this.#topics.has(topic)) {
      refused = fail('unknown_topic', `unknown topic ${topic}`);
    }
    if (refused) {
      if (!this.#pools.live(pool, topic)) this.#watches.unwatch(hub, topic);
      return refused;
    }
    this.#pools.add(pool, topic, { member: member.isolateId, token: member.token ?? '', keys });
    return { ok: true, value: null };
  }

  /** A hub's `leave` (point 38): ends the hub's watch of the topic once no member is left. */
  leave(hub: Connection, p: unknown): CallResult {
    if (!hub.hub || hub.pool === undefined)
      return fail('invalid', 'leave comes only from a pool hub');
    if (!isObject(p)) return fail('invalid', 'leave needs a member, a token and a topic');
    const { member, token, topic } = p;
    if (typeof member !== 'string' || typeof token !== 'string' || typeof topic !== 'string') {
      return fail('invalid', 'leave needs a member, a token and a topic');
    }
    for (const h of this.#pools.leave(hub.pool, topic, member, token)) {
      h.answer(fail('not_found', `isolate "${member}" left ${topic} before it was attached`));
    }
    if (!this.#pools.live(hub.pool, topic)) this.#watches.unwatch(hub, topic);
    return { ok: true, value: null };
  }

  /**
   * A pool member is detached (point 42): its joins end. Suspending, they
   * become sleeper entries under its own id, with their keys (point 46), and
   * the topics keep their snapshot maps for its wake (point 45). A topic
   * with no member left ends the hub's watch.
   */
  detachMember(conn: Connection, opts: { wake?: boolean; suspended?: boolean }): void {
    const pool = conn.pool;
    const token = conn.token;
    if (pool === undefined || token === undefined) return;
    const { joined, held } = this.#pools.detachMember(pool, conn.isolateId, token);
    for (const h of held) {
      h.answer(fail('not_found', `isolate "${conn.isolateId}" is no longer attached`));
    }
    const hub = this.#hubConn(pool);
    for (const { topic, keys } of joined) {
      if (opts.suspended) this.#watches.hold(topic, conn.isolateId);
      if (opts.wake) this.#sleepers.sleep(topic, conn.isolateId, keys);
      if (hub && !this.#pools.live(pool, topic)) this.#watches.unwatch(hub, topic);
    }
  }

  /** Who the wide-watch warning names (point 48): a hub's unfiltered members, or the isolate. */
  describe(id: string, topic: string): string {
    const pool = this.#pools.poolOf(id);
    if (pool === undefined) return `isolate "${id}" watches`;
    const names = this.#pools.unfiltered(pool, topic).map((n) => `"${n}"`);
    if (names.length === 1) return `isolate ${names[0] ?? ''} in pool "${pool}" watches`;
    return `isolates ${names.join(', ')} in pool "${pool}" watch`;
  }
}
