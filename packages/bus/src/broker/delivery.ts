import {
  isSystemTopic,
  matchAny,
  type BusRecord,
  type CallResult,
  type StartPosition,
} from '@isoloop/protocol';
import type { LogEngine } from '../engine/types';
import {
  fail,
  hash,
  isOffset,
  isSeq,
  isStartPosition,
  type Connection,
  type Delivered,
  type Group,
  type Message,
  type Reply,
  type Subscription,
  type Topic,
} from './connection';
import { newWindow, type Pacer } from './pacing';
import type { RequestBook } from './requests';
import type { WatchBook } from './watch';

/** What a subscription keeps for `Delivery.missed`. */
type Arrived = Pick<Subscription, 'other' | 'since' | 'own'>;

/** What delivery needs from the broker. */
export type DeliveryOptions = {
  engine: LogEngine;
  pacer: Pacer | undefined;
  /** Records per `deliver`, at most. */
  batch: number;
  /** Credit per subscription. */
  inboxLimit: number;
  durable: (topic: string) => boolean;
  topics: ReadonlyMap<string, Topic>;
  conns: ReadonlyMap<string, Connection>;
  requests: RequestBook;
  watches: WatchBook;
  /** Dev builds warn about a repeated subscribe. */
  dev: boolean;
};

/** Subscriptions, consumer groups and commits: who gets which record, under credit (design §6.3). */
export class Delivery {
  readonly #engine: LogEngine;
  /** Adaptive delivery (ADR 0028); `undefined` with a 0 ms window. */
  readonly #pacer: Pacer | undefined;
  readonly #batch: number;
  readonly #inboxLimit: number;
  readonly #durable: (topic: string) => boolean;
  readonly #topics: ReadonlyMap<string, Topic>;
  readonly #conns: ReadonlyMap<string, Connection>;
  readonly #requests: RequestBook;
  readonly #watches: WatchBook;
  readonly #dev: boolean;
  readonly #groups = new Map<string, Group>();
  /** Consumers whose offsets were dropped by `detach { keepOffsets: false }`, per topic. */
  readonly #forgotten = new Set<string>();

  constructor(opts: DeliveryOptions) {
    this.#engine = opts.engine;
    this.#pacer = opts.pacer;
    this.#batch = opts.batch;
    this.#inboxLimit = opts.inboxLimit;
    this.#durable = opts.durable;
    this.#topics = opts.topics;
    this.#conns = opts.conns;
    this.#requests = opts.requests;
    this.#watches = opts.watches;
    this.#dev = opts.dev;
  }

  /** Drops a consumer's offsets on every topic: it starts as if it never committed. */
  forget(consumer: string): void {
    for (const name of this.#topics.keys()) this.#forgotten.add(`${name}\u0000${consumer}`);
  }

  /** An isolate's `subscribe`: held while the topic seeds. */
  onSubscribe(conn: Connection, p: Message<'subscribe'>, reply: Reply): void {
    if (this.#dev) this.#warnRepeatSubscribe(conn, p.topic);
    const held = this.#topics.get(p.topic)?.seeding;
    if (held && (isSystemTopic(p.topic) || matchAny(conn.grants.subscribe, p.topic))) {
      // Answered once the seed ends, so history comes before anything new.
      held.push({ conn, from: p.from, group: p.group, resent: p.resent, reply });
      return;
    }
    reply(this.subscribe(conn, p.topic, p));
  }

  /** An isolate's `unsubscribe`, which also answers the subscribes it had waiting on a seed. */
  onUnsubscribe(conn: Connection, topic: string, reply: Reply): void {
    const held = this.#topics.get(topic)?.seeding;
    if (held) {
      for (let i = held.length - 1; i >= 0; i--) {
        const h = held[i];
        if (h?.conn !== conn) continue;
        held.splice(i, 1);
        h.reply(fail('invalid', 'unsubscribed before the seed ended'));
      }
    }
    const sub = conn.subs.get(topic);
    if (sub) this.leave(sub);
    conn.subs.delete(topic);
    reply({ ok: true, value: null });
  }

  /** An isolate's `commits`: its subscriptions' offsets, and its watches' `seen`. */
  onCommits(conn: Connection, p: Message<'commits'>, reply: Reply): void {
    // Each entry stands alone (ADR 0016, decision 1): one that fails
    // doesn't stop the others. With an id, the reply is the first failure.
    const offsets: unknown = p.offsets;
    if (!Array.isArray(offsets)) {
      reply(fail('invalid', 'commits needs an offsets array'));
      return;
    }
    let first: CallResult = { ok: true, value: null };
    for (const e of offsets as unknown[]) {
      const r =
        typeof e === 'object' && e !== null && 'topic' in e && typeof e.topic === 'string'
          ? this.#commit(
              conn,
              e.topic,
              'offset' in e ? e.offset : undefined,
              'seq' in e ? e.seq : undefined,
              'partial' in e ? e.partial : undefined,
            )
          : fail('invalid', 'each commit needs a topic, an offset and a seq');
      if (!r.ok && first.ok) first = r;
    }
    const seen = this.#seen(conn, p.seen);
    reply(first.ok ? seen : first);
  }

  /** `seen` settles views (ADR 0023, point 13), each entry on its own too. */
  #seen(conn: Connection, seen: unknown): CallResult {
    if (seen !== undefined && !Array.isArray(seen)) return fail('invalid', 'seen must be an array');
    let first: CallResult = { ok: true, value: null };
    for (const e of (seen ?? []) as unknown[]) {
      const r =
        typeof e === 'object' && e !== null && 'topic' in e && typeof e.topic === 'string'
          ? this.#watches.seen(conn, e.topic, 'vseq' in e ? e.vseq : undefined)
          : fail('invalid', 'each seen needs a topic and a vseq');
      if (!r.ok && first.ok) first = r;
    }
    return first;
  }

  // Dev only: a second subscribe on one connection replaces the first: two
  // bus.subscribe calls on one topic, or one beside the adapters' useTopic.
  #warnRepeatSubscribe(conn: Connection, topic: string): void {
    if (conn.warned.has(topic)) return;
    const held = this.#topics.get(topic)?.seeding?.some((h) => h.conn === conn) ?? false;
    if (!held && !conn.subs.has(topic)) return;
    conn.warned.add(topic);
    console.warn(
      `[isoloop] isolate "${conn.isolateId}" subscribed to "${topic}" again; the newer subscription replaced the older one (a second bus.subscribe on this topic, or one beside a useTopic).`,
    );
  }

  /** `latest` is the offset `from: 'latest'` starts at; without it, the head. */
  subscribe(
    conn: Connection,
    name: string,
    { from, group, resent }: { from: unknown; group?: unknown; resent?: unknown },
    latest?: number,
  ): CallResult {
    if (!isStartPosition(from)) {
      return fail('invalid', 'from must be latest, earliest or committed');
    }
    if (group !== undefined && (typeof group !== 'string' || group === '')) {
      return fail('invalid', 'group must be a non-empty string');
    }
    if (!isSystemTopic(name) && !matchAny(conn.grants.subscribe, name)) {
      return fail('forbidden', `no subscribe grant for ${name}`);
    }
    if (!this.#topics.has(name)) return fail('unknown_topic', `unknown topic ${name}`);
    if (conn.reset && !conn.reset.has(name) && !this.#durable(name)) {
      // Exactly one reset per memory topic per reattached connection (I11).
      conn.reset.add(name);
      conn.port.post({ v: 1, t: 'reset', p: { topic: name, reason: 'bus_restart' } });
    }
    const head = conn.reset && resent === true ? (latest ?? this.#newLog(name)) : latest;
    const old = conn.subs.get(name);
    const arrived = this.#arrived(name, old, group);
    if (old) this.leave(old);
    const sub: Subscription = {
      conn,
      topic: name,
      group: undefined,
      cursor: 0,
      credit: this.#inboxLimit,
      unacked: [],
      ...arrived,
      seq: 0,
      scheduled: false,
      win: newWindow(),
      tally: { deliveries: 0, records: 0 },
    };
    conn.subs.set(name, sub);
    if (group === undefined) {
      const start =
        conn.reset && resent !== false && this.#resumes(conn, name) ? 'committed' : from;
      sub.cursor = this.#start(name, conn.isolateId, start, head);
      this.#schedule(sub);
      return { ok: true, value: { from: sub.cursor } };
    }
    const g = this.#join(sub, group, from, head);
    return { ok: true, value: { from: g.cursor, group } };
  }

  /**
   * Whether a subscription sent again after a bus restart goes on after what
   * it committed on the old bus (ADR 0007, step 3), not at its `from` again:
   * its handlers already saw the records before that. A new one doesn't: the
   * commit under its id is an earlier instance's. A group's is `#join`'s.
   */
  #resumes(conn: Connection, name: string): boolean {
    return this.#durable(name) && this.#committed(name, conn.isolateId) !== undefined;
  }

  /**
   * Where `from: 'latest'` starts for a subscription that was running on the
   * old bus (ADR 0007, step 3). A memory topic's log is new since then, and
   * publishes may have reached it before this subscribe, so it starts at the
   * first record, after any history a seed copied. A persistent topic's log
   * has older records too: there it's the head.
   */
  #newLog(name: string): number | undefined {
    if (this.#durable(name)) return undefined;
    return Math.max(this.#engine.tail(name), this.#topics.get(name)?.seededTo ?? 0);
  }

  /**
   * Adds a member to a group. A group with no members starts after its
   * committed offset when it has one, whatever `from` says, and at `from`
   * only before its first commit (ADR 0016, point 14). A member joining a
   * group that has members takes records from where the group is.
   */
  #join(sub: Subscription, name: string, from: StartPosition, latest?: number): Group {
    const id = `${sub.topic}\u0000${name}`;
    let g = this.#groups.get(id);
    if (!g) {
      const consumer = `group:${name}`;
      const committed = this.#committed(sub.topic, consumer) !== undefined;
      g = {
        topic: sub.topic,
        name,
        consumer,
        cursor: this.#start(sub.topic, consumer, committed ? 'committed' : from, latest),
        members: [],
        rr: 0,
        unacked: [],
        tally: { deliveries: 0, records: 0 },
        redeliver: [],
        scheduled: false,
        win: newWindow(),
      };
      this.#groups.set(id, g);
    }
    sub.group = g;
    g.members.push(sub);
    g.members.sort((a, b) => (a.conn.isolateId < b.conn.isolateId ? -1 : 1));
    this.#scheduleGroup(g);
    return g;
  }

  /**
   * What a new subscription starts with for `missed`: nothing, unless the one
   * it replaces left a record, or its group goes on with the other members.
   */
  #arrived(name: string, old: Subscription | undefined, group: string | undefined): Arrived {
    const goesOn = old?.group?.name === group && (old?.group?.members.length ?? 0) > 1;
    if (!old || !(goesOn || this.missed(old))) {
      return { other: -1, since: this.#engine.head(name), own: new Set() };
    }
    return { other: old.other, since: old.since, own: old.own };
  }

  /**
   * Whether a record from outside (`Subscription.other`) is unfinished:
   * delivered and not committed, or held back by credit or pacing. In a
   * group, only for its last member: the others take what a member leaves.
   */
  missed(sub: Subscription): boolean {
    const g = sub.group;
    if (g && g.members.length > 1) return false;
    if (!g) return sub.other >= (sub.unacked[0]?.offset ?? sub.cursor);
    if (sub.other >= g.cursor) return true;
    const from = Math.max(sub.since, this.#engine.tail(sub.topic));
    return g.unacked.some((u) => u.offset >= from && !sub.own.has(u.offset));
  }

  /** Ends a subscription. A group member's uncommitted records go to the others. */
  leave(sub: Subscription): void {
    const g = sub.group;
    if (!g) return;
    sub.group = undefined;
    g.members = g.members.filter((m) => m !== sub);
    if (g.members.length === 0) {
      // Offsets are kept under the group's consumer id; the next member resumes from them.
      this.#groups.delete(`${g.topic}\u0000${g.name}`);
      return;
    }
    for (const u of g.unacked) {
      if (u.member === sub) {
        u.member = undefined;
        g.redeliver.push(u.offset);
      }
    }
    g.redeliver.sort((a, b) => a - b);
    this.#scheduleGroup(g);
  }

  /** `latest` → the offset given or head, `earliest` → tail, `committed` → committed + 1, else earliest. */
  #start(name: string, consumer: string, from: StartPosition, latest?: number): number {
    if (from === 'latest') return latest ?? this.#engine.head(name);
    if (from === 'committed') {
      const c = this.#committed(name, consumer);
      if (c !== undefined) return c + 1;
    }
    return this.#engine.tail(name);
  }

  #committed(name: string, consumer: string): number | undefined {
    if (this.#forgotten.has(`${name}\u0000${consumer}`)) return undefined;
    return this.#engine.committed(name, consumer);
  }

  /**
   * A commit covers the records delivered up to `offset`. In a group it also
   * needs their delivery's `seq` at or below `seq`: a record redelivered to
   * this member after the deliveries the commit settled has a higher one,
   * whatever its offset (ADR 0016, point 12). `partial` also covers the
   * first records of delivery `seq + 1`, the ones settled before a member
   * stops partway through it (point 17). An own subscription's deliveries
   * are in order, so the offset alone decides there.
   */
  #commit(
    conn: Connection,
    name: string,
    offset: unknown,
    seq: unknown,
    partial: unknown,
  ): CallResult {
    const sub = conn.subs.get(name);
    if (!sub) return fail('forbidden', `not subscribed to ${name}`);
    if (!isOffset(offset)) return fail('invalid', 'offset must be a non-negative integer');
    if (!isSeq(seq)) return fail('invalid', 'seq must be a non-negative integer');
    if (partial !== undefined && !isSeq(partial))
      return fail('invalid', 'partial must be a non-negative integer');
    const part = isSeq(partial) ? partial : 0;
    if (offset >= this.#engine.head(name)) {
      return fail('invalid', `offset ${offset} is not in ${name} yet`);
    }
    const g = sub.group;
    const covers = (d: Delivered): boolean =>
      g
        ? (d.offset <= offset && d.seq <= seq) || (d.seq === seq + 1 && d.i < part)
        : d.offset <= offset;
    // A commit restores credit for the delivered records it covers.
    const before = sub.unacked.length;
    if (g) sub.unacked = sub.unacked.filter((d) => !covers(d));
    else while (sub.unacked[0] && covers(sub.unacked[0])) sub.unacked.shift();
    const freed = before - sub.unacked.length;
    sub.credit += freed;
    if (g) {
      g.unacked = g.unacked.filter((u) => !(u.member === sub && covers(u)));
      // The group's offset only moves past records every member has committed.
      const upTo = (g.unacked[0]?.offset ?? g.cursor) - 1;
      const prev = this.#engine.committed(name, g.consumer) ?? -1;
      if (upTo > prev) this.#engine.commit(name, g.consumer, upTo);
      if (freed > 0) this.#scheduleGroup(g);
    } else {
      this.#forgotten.delete(`${name}\u0000${conn.isolateId}`);
      this.#engine.commit(name, conn.isolateId, offset);
      if (freed > 0) this.#schedule(sub);
    }
    return { ok: true, value: null };
  }

  /** `producer`'s record, published from `pool`, landed on the topic at `offset`: its subscriptions deliver. */
  fanOut(name: string, producer: string, pool: string | undefined, offset: number): void {
    for (const conn of this.#conns.values()) {
      const sub = conn.subs.get(name);
      if (!sub) continue;
      const g = sub.group;
      if (producer !== conn.isolateId && (!pool || pool !== conn.pool)) sub.other = offset;
      else if (g) this.#ownRecord(sub, g, offset);
      if (g) this.#scheduleGroup(g);
      else this.#schedule(sub);
    }
  }

  /** Keeps `offset` as `sub`'s own, and forgets those finished by its group or gone from the log. */
  #ownRecord(sub: Subscription, g: Group, offset: number): void {
    const from = Math.max(g.unacked[0]?.offset ?? g.cursor, this.#engine.tail(sub.topic));
    for (const o of sub.own) {
      if (o >= from) break;
      sub.own.delete(o);
    }
    sub.own.add(offset);
  }

  /**
   * Queues one pump per subscription per microtask, so records published in
   * the same task go out together. A busy subscription waits for its window
   * instead (ADR 0028, decision 2).
   */
  #schedule(sub: Subscription): void {
    if (sub.scheduled) return;
    sub.scheduled = true;
    queueMicrotask(() => {
      sub.scheduled = false;
      if (!this.#live(sub)) return;
      const ready = this.#engine.head(sub.topic) - sub.cursor;
      if (this.#pacer?.hold(sub.win, ready, () => this.#paced(sub))) return;
      this.#paced(sub);
    });
  }

  /** The subscription is still the one its connection holds: not replaced, dropped or detached. */
  #live(sub: Subscription): boolean {
    return this.#conns.get(sub.conn.isolateId) === sub.conn && sub.conn.subs.get(sub.topic) === sub;
  }

  /** Pumps a live subscription; a `deliver` sent makes its window busy. */
  #paced(sub: Subscription): void {
    if (!this.#live(sub)) return;
    const seq = sub.seq;
    this.#pump(sub);
    if (sub.seq !== seq) this.#pacer?.sent(sub.win, () => this.#paced(sub));
  }

  /**
   * Reads evicted records back from disk (M2b task 11), then calls `then`
   * to pump again. A page that fails is retried by the next pump: the next
   * publish or commit.
   */
  #pageIn(topic: string, offset: number, then: () => void): void {
    this.#engine.page(topic, offset).then(then, (e: unknown) => {
      console.warn(`[isoloop] reading ${topic}@${offset} back from disk failed`, e);
    });
  }

  #scheduleGroup(g: Group): void {
    if (g.scheduled) return;
    g.scheduled = true;
    queueMicrotask(() => {
      g.scheduled = false;
      if (!this.#liveGroup(g)) return;
      const ready = this.#engine.head(g.topic) - g.cursor + g.redeliver.length;
      if (this.#pacer?.hold(g.win, ready, () => this.#pacedGroup(g))) return;
      this.#pacedGroup(g);
    });
  }

  #liveGroup(g: Group): boolean {
    return this.#groups.get(`${g.topic}\u0000${g.name}`) === g;
  }

  /** Pumps a live group; a `deliver` to any member makes the group's window busy. */
  #pacedGroup(g: Group): void {
    if (!this.#liveGroup(g)) return;
    const sent = (): number => g.members.reduce((n, m) => n + m.seq, 0);
    const before = sent();
    this.#pumpGroup(g);
    if (sent() !== before) this.#pacer?.sent(g.win, () => this.#pacedGroup(g));
  }

  /** Expired records between the cursor and the tail, as a gap. Compaction is not a gap. */
  #gap(topic: string, cursor: number): { from: number; to: number } | undefined {
    const tail = this.#engine.tail(topic);
    if (cursor >= tail) return undefined;
    if (this.#topics.get(topic)?.def.retention.kind === 'compacted') return undefined;
    return { from: cursor, to: tail - 1 };
  }

  /** Sends one `deliver`, numbered with the subscription's next `seq`, and returns it. */
  #deliver(sub: Subscription, records: BusRecord[], gap?: { from: number; to: number }): number {
    const seq = ++sub.seq;
    for (const [i, r] of records.entries()) {
      sub.unacked.push({ offset: r.offset, seq, i });
      if (r.req) this.#requests.delivered(sub, r.offset);
    }
    sub.credit -= records.length;
    const tally = (sub.group ?? sub).tally;
    tally.deliveries++;
    tally.records += records.length;
    sub.conn.counts.deliver++;
    sub.conn.port.post({
      v: 1,
      t: 'deliver',
      p: gap ? { topic: sub.topic, records, gap, seq } : { topic: sub.topic, records, seq },
    });
    return seq;
  }

  /**
   * Delivers from the cursor while there is credit, in batches. At 0 credit
   * the subscription is paused: nothing is queued, only the cursor is kept,
   * and a commit resumes it from the log. Records that expired meanwhile are
   * reported as `gap`.
   */
  #pump(sub: Subscription): void {
    if (sub.credit <= 0) return;
    let gap = this.#gap(sub.topic, sub.cursor);
    if (gap) sub.cursor = gap.to + 1;
    const head = this.#engine.head(sub.topic);
    while (sub.credit > 0 && sub.cursor < head) {
      if (!this.#engine.readable(sub.topic, sub.cursor)) {
        // Evicted to disk: read back in, then go on from here.
        this.#pageIn(sub.topic, sub.cursor, () => this.#schedule(sub));
        break;
      }
      const records = this.#engine.read(sub.topic, sub.cursor, Math.min(this.#batch, sub.credit));
      const last = records.at(-1);
      if (!last) {
        sub.cursor = head;
        break;
      }
      sub.cursor = last.offset + 1;
      this.#deliver(sub, records, gap);
      gap = undefined;
    }
    if (gap) this.#deliver(sub, [], gap);
  }

  /** The member a record goes to: by key hash, or round-robin when keyless. */
  #owner(g: Group, rec: BusRecord): Subscription | undefined {
    const n = g.members.length;
    return g.members[rec.key === undefined ? g.rr % n : hash(rec.key) % n];
  }

  /**
   * Hands records to group members: first those a departed member left
   * uncommitted, then new ones from the group cursor. If a record's member is
   * out of credit the group waits for it, which keeps per-key order.
   */
  #pumpGroup(g: Group): void {
    if (g.members.length === 0) return;
    type Entry = Group['unacked'][number];
    const batches = new Map<
      Subscription,
      { records: BusRecord[]; entries: { entry: Entry; i: number }[] }
    >();
    const flush = (m: Subscription): void => {
      const b = batches.get(m);
      batches.delete(m);
      if (!b || b.records.length === 0) return;
      // Each entry keeps the seq it went out in, a redelivered one included.
      const seq = this.#deliver(m, b.records);
      for (const { entry, i } of b.entries) {
        entry.seq = seq;
        entry.i = i;
      }
    };
    /** Credit left once the records batched for it go out. */
    const room = (m: Subscription | undefined): number =>
      m ? m.credit - (batches.get(m)?.records.length ?? 0) : 0;
    const give = (m: Subscription, rec: BusRecord, entry: Entry | undefined): void => {
      const b = batches.get(m) ?? { records: [], entries: [] };
      if (entry) b.entries.push({ entry, i: b.records.length });
      b.records.push(rec);
      batches.set(m, b);
      if (rec.key === undefined) g.rr++;
      if (b.records.length >= this.#batch) flush(m);
    };

    const gap = this.#gap(g.topic, g.cursor);
    if (gap) {
      g.cursor = gap.to + 1;
      for (const m of g.members) this.#deliver(m, [], gap);
    }
    const tail = this.#engine.tail(g.topic);
    let blocked = false;
    while (g.redeliver.length > 0) {
      const offset = g.redeliver[0] ?? 0;
      if (offset >= tail && !this.#engine.readable(g.topic, offset)) {
        this.#pageIn(g.topic, offset, () => this.#scheduleGroup(g));
        blocked = true;
        break;
      }
      const rec = offset >= tail ? this.#engine.read(g.topic, offset, 1)[0] : undefined;
      if (rec?.offset !== offset) {
        // Gone from the log meanwhile: nothing left to hand over.
        g.redeliver.shift();
        g.unacked = g.unacked.filter((u) => u.offset !== offset);
        continue;
      }
      const m = this.#owner(g, rec);
      if (!m || room(m) <= 0) {
        blocked = true;
        break;
      }
      g.redeliver.shift();
      const entry = g.unacked.find((u) => u.offset === offset);
      if (entry) entry.member = m;
      give(m, rec, entry);
    }
    const head = this.#engine.head(g.topic);
    let more = !blocked;
    while (more && g.cursor < head) {
      if (!this.#engine.readable(g.topic, g.cursor)) {
        this.#pageIn(g.topic, g.cursor, () => this.#scheduleGroup(g));
        break;
      }
      const records = this.#engine.read(g.topic, g.cursor, this.#batch);
      if (records.length === 0) {
        g.cursor = head;
        break;
      }
      for (const rec of records) {
        const m = this.#owner(g, rec);
        if (!m || room(m) <= 0) {
          more = false;
          break;
        }
        const entry = { offset: rec.offset, member: m, seq: 0, i: 0 };
        g.unacked.push(entry);
        give(m, rec, entry);
        g.cursor = rec.offset + 1;
      }
    }
    for (const m of batches.keys()) flush(m);
  }
}
