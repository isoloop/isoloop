import type { CallResult, WatchKey } from '@isoloop/protocol';

/**
 * A member's watch of one topic through its pool's hub (ADR 0023, point
 * 36): the member's isolate id, the instance its `attach` named, and its
 * keys (`undefined` for every key).
 *
 * @internal
 */
export type Join = {
  readonly member: string;
  readonly token: string;
  readonly keys: ReadonlySet<WatchKey> | undefined;
};

/**
 * A `join` that came before its member's `attach`: applied and answered at
 * the `attach` with the same token, or answered with a failure when it can't
 * be (point 36).
 *
 * @internal
 */
export type HeldJoin = Join & {
  readonly topic: string;
  readonly answer: (r: CallResult) => void;
};

type Pool = {
  /** The hub connection's id, once the hub is attached. */
  hub: string | undefined;
  /** Accepted joins per topic, one per member. */
  joins: Map<string, Map<string, Join>>;
  held: HeldJoin[];
  /** Tokens of member instances already detached: their late joins are refused. */
  gone: Set<string>;
};

/**
 * Pools and their hubs in the bus worker (ADR 0023, points 35 to 38 and 42):
 * which hub connection serves each pool, the members' joins per topic, the
 * joins held for members not attached yet, and the member instances already
 * gone. It holds state only; the broker checks grants and ends watches.
 *
 * @internal
 */
export class PoolBook {
  readonly #pools = new Map<string, Pool>();
  /** Hub connection id → its pool. */
  readonly #hubs = new Map<string, string>();

  #pool(name: string): Pool {
    let p = this.#pools.get(name);
    if (!p) {
      p = { hub: undefined, joins: new Map(), held: [], gone: new Set() };
      this.#pools.set(name, p);
    }
    return p;
  }

  /** `hubId` is `pool`'s hub from now on. A pool's earlier hub, if any, leaves its joins behind. */
  attachHub(hubId: string, pool: string): void {
    const p = this.#pool(pool);
    if (p.hub !== undefined && p.hub !== hubId) {
      this.#hubs.delete(p.hub);
      p.joins.clear();
      p.held = [];
    }
    p.hub = hubId;
    this.#hubs.set(hubId, pool);
  }

  /**
   * The hub `hubId` is detached: its pool's state goes with it, since a pool
   * that starts again gets a new hub (point 42). Returns the joins still held.
   */
  detachHub(hubId: string): HeldJoin[] {
    const pool = this.#hubs.get(hubId);
    if (pool === undefined) return [];
    this.#hubs.delete(hubId);
    const p = this.#pools.get(pool);
    this.#pools.delete(pool);
    return p?.held ?? [];
  }

  /** The pool `hubId` serves, if it is a hub. */
  poolOf(hubId: string): string | undefined {
    return this.#hubs.get(hubId);
  }

  /** `pool`'s hub connection id, if attached. */
  hubOf(pool: string): string | undefined {
    return this.#pools.get(pool)?.hub;
  }

  /** Whether the member instance `token` of `pool` was detached. */
  gone(pool: string, token: string): boolean {
    return this.#pools.get(pool)?.gone.has(token) ?? false;
  }

  /** Records an accepted join, replacing the member's earlier one on the topic. */
  add(pool: string, topic: string, join: Join): void {
    const p = this.#pool(pool);
    let m = p.joins.get(topic);
    if (!m) p.joins.set(topic, (m = new Map<string, Join>()));
    m.set(join.member, join);
  }

  /** Holds a join until its member's `attach`. */
  hold(pool: string, held: HeldJoin): void {
    this.#pool(pool).held.push(held);
  }

  /** Takes the held joins of the member instance `token`, in the order they came. */
  takeHeld(pool: string, member: string, token: string): HeldJoin[] {
    const p = this.#pools.get(pool);
    if (!p) return [];
    const mine = p.held.filter((h) => h.member === member && h.token === token);
    if (mine.length > 0) p.held = p.held.filter((h) => !mine.includes(h));
    return mine;
  }

  /**
   * The member instance `token` stopped watching `topic`: removes its join
   * and any join of it still held there, which it returns. A `leave` from
   * another instance of the member removes nothing.
   */
  leave(pool: string, topic: string, member: string, token: string): HeldJoin[] {
    const p = this.#pools.get(pool);
    if (!p) return [];
    const m = p.joins.get(topic);
    if (m?.get(member)?.token === token) {
      m.delete(member);
      if (m.size === 0) p.joins.delete(topic);
    }
    const dropped = p.held.filter(
      (h) => h.topic === topic && h.member === member && h.token === token,
    );
    if (dropped.length > 0) p.held = p.held.filter((h) => !dropped.includes(h));
    return dropped;
  }

  /**
   * The member instance `token` is detached: removes every join of it and
   * marks it gone, so a join of it that comes later is refused. Returns the
   * topics it had joined with their keys, and the joins of it still held.
   */
  detachMember(
    pool: string,
    member: string,
    token: string,
  ): { joined: { topic: string; keys: ReadonlySet<WatchKey> | undefined }[]; held: HeldJoin[] } {
    const p = this.#pool(pool);
    p.gone.add(token);
    const joined: { topic: string; keys: ReadonlySet<WatchKey> | undefined }[] = [];
    for (const [topic, m] of p.joins) {
      const j = m.get(member);
      if (j?.token !== token) continue;
      joined.push({ topic, keys: j.keys });
      m.delete(member);
      if (m.size === 0) p.joins.delete(topic);
    }
    const held = p.held.filter((h) => h.member === member && h.token === token);
    if (held.length > 0) p.held = p.held.filter((h) => !held.includes(h));
    return { joined, held };
  }

  /** Whether any member of `pool` has joined `topic`, or has a join of it held. */
  live(pool: string, topic: string): boolean {
    const p = this.#pools.get(pool);
    if (!p) return false;
    return (p.joins.get(topic)?.size ?? 0) > 0 || p.held.some((h) => h.topic === topic);
  }

  /** The members of `pool` whose join of `topic` has no keys: they watch every key. */
  unfiltered(pool: string, topic: string): string[] {
    const m = this.#pools.get(pool)?.joins.get(topic);
    return m ? [...m.values()].filter((j) => j.keys === undefined).map((j) => j.member) : [];
  }

  /** Accepted member joins per topic, over every pool: the `members` figure (point 48). */
  memberCounts(): Map<string, number> {
    const out = new Map<string, number>();
    for (const p of this.#pools.values()) {
      for (const [topic, m] of p.joins) out.set(topic, (out.get(topic) ?? 0) + m.size);
    }
    return out;
  }
}
