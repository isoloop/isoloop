import type { BusRecord, CallResult, SeedEvent } from '@isoloop/protocol';
import type { LogEngine } from '../engine/types';
import { check } from './check';
import {
  fail,
  validate,
  type Connection,
  type Pending,
  type Topic,
  type Validated,
} from './connection';
import { topicConfig, type Contracts } from '../contracts/topic';
import type { Delivery } from './delivery';
import type { Publishing } from './publishing';
import {
  copySeed,
  mapRecord,
  SEED_REJECTED,
  SEED_REPORTS_PER_SEC,
  seedDone,
  seedOrder,
  seedPending,
  type SeedVerdict,
} from './seed';
import type { WatchBook } from './watch';

/** What seeding needs from the broker. */
export type SeedingOptions = {
  engine: LogEngine;
  now: () => number;
  dev: boolean;
  /** The contracts' topics, whose seeds may name sources they don't list. */
  contracts: Contracts;
  topics: ReadonlyMap<string, Topic>;
  conns: ReadonlyMap<string, Connection>;
  publishing: Publishing;
  delivery: Delivery;
  watches: WatchBook;
  onSeed: (e: SeedEvent) => void;
};

/** Topics that start from an older one, or follow it (ADR 0003, decision 18). */
export class Seeding {
  readonly #engine: LogEngine;
  readonly #now: () => number;
  readonly #dev: boolean;
  readonly #topics: ReadonlyMap<string, Topic>;
  readonly #conns: ReadonlyMap<string, Connection>;
  readonly #publishing: Publishing;
  readonly #delivery: Delivery;
  readonly #watches: WatchBook;
  readonly #onSeed: (e: SeedEvent) => void;
  /** Seed sources the contracts don't list: in the engine, so seeds can read them, but not open to isolates. */
  readonly sources: Set<string> = new Set();
  /** Topics whose seed has ended or failed, closed until the disk has its marks. */
  readonly #ended = new Set<string>();
  readonly #followReports = new Map<
    string,
    (offset: number, v: Extract<SeedVerdict, { ok: false }>) => void
  >();

  constructor(opts: SeedingOptions) {
    this.#engine = opts.engine;
    this.#now = opts.now;
    this.#dev = opts.dev;
    this.#topics = opts.topics;
    this.#conns = opts.conns;
    this.#publishing = opts.publishing;
    this.#delivery = opts.delivery;
    this.#watches = opts.watches;
    this.#onSeed = opts.onSeed;
    for (const def of opts.contracts.topics) {
      const from = def.seed?.from;
      if (!from || this.#topics.has(from.name) || this.sources.has(from.name)) continue;
      this.#engine.createTopic(topicConfig(from));
      this.sources.add(from.name);
    }
  }

  /**
   * Starts every declared seed whose topic is empty and whose source has
   * records, or is seeding itself (ADR 0003, decision 18). The topics are
   * marked seeding before this returns, so call it before any connection is
   * attached. Resolves when every seed has ended. The bus worker calls it
   * only when it holds the files: elsewhere persistent topics start empty.
   */
  seed(): Promise<void> {
    const runs = new Map<string, Promise<void>>();
    for (const def of seedOrder([...this.#topics.values()].map((t) => t.def))) {
      const topic = this.#topics.get(def.name);
      const seed = def.seed;
      if (!topic || !seed) continue;
      const from = seed.from.name;
      const before = runs.get(from);
      const hasData = this.#engine.head(from) > this.#engine.tail(from);
      if (seedDone(this.#engine, def.name)) continue;
      // A seed cut short resumes; otherwise only an empty topic seeds, from a source with records.
      if (!seedPending(this.#engine, def.name)) {
        if (this.#engine.head(def.name) > 0 || (!hasData && !before)) continue;
      }
      topic.seeding = [];
      const run = (before ?? Promise.resolve())
        .then(() =>
          copySeed({
            engine: this.#engine,
            to: def.name,
            from,
            map: seed.map,
            sourceFailed: () => before !== undefined && seedPending(this.#engine, from),
            accept: (value) => {
              const v = validate(def.schema, value);
              const verdict = (r: Validated): SeedVerdict => {
                const c = check(def.name, r, this.#dev, def.durability === 'persistent');
                if (c.ok) return { ok: true, value: c.value };
                return {
                  ok: false,
                  code: c.error.code,
                  issues: c.error.issues ?? [{ message: c.error.message, path: [] }],
                };
              };
              return v instanceof Promise ? v.then(verdict) : verdict(v);
            },
            onEnd: (r) => {
              this.#ended.add(def.name);
              if (r) this.#onSeed({ kind: 'seeded', topic: def.name, ...r });
            },
            onReject: this.#seedReporter(def.name, from),
          }),
        )
        .then(
          () => this.#open(def.name, topic),
          (e: unknown) => {
            console.warn(`[isoloop] seeding ${def.name} from ${from} failed`, e);
            this.#open(def.name, topic);
          },
        );
      runs.set(def.name, run);
    }
    return Promise.all(runs.values()).then(() => {});
  }

  /**
   * `follow` (ADR 0003, decision 18): a record appended to a seed source goes
   * on, through `map` and the topic's schema, to each topic that follows it
   * and isn't seeding (a seed in progress copies it itself). Once the seed has
   * ended it waits with the topic's publishes until the topic opens. It keeps its
   * producer, and with it the `pool` it was published from.
   */
  follow(source: string, rec: BusRecord, pool: string | undefined): void {
    for (const topic of this.#topics.values()) {
      const seed = topic.def.seed;
      if (!seed?.follow || seed.from.name !== source) continue;
      const name = topic.def.name;
      if (topic.seeding && !this.#ended.has(name)) continue;
      let report = this.#followReports.get(name);
      if (!report) this.#followReports.set(name, (report = this.#seedReporter(name, source)));
      const rejected = report;
      const mapped = mapRecord(seed.map, rec);
      if (!mapped.ok) {
        rejected(rec.offset, mapped);
        continue;
      }
      const pending: Pending = {
        bytes: 0,
        producer: rec.producer,
        pool,
        key: rec.key,
        req: undefined,
        ts: rec.ts,
        done: false,
        result: undefined,
        settle: (r) => {
          if (!r.ok) {
            const issues = r.error.issues ?? [{ message: r.error.message, path: [] }];
            rejected(rec.offset, { ok: false, code: r.error.code, issues });
          }
        },
      };
      this.#publishing.enqueue(name, topic, pending, validate(topic.def.schema, mapped.value));
    }
  }

  /**
   * Why `kernel.dropTopic(name)` may not delete `name`, if it may not (ADR
   * 0003, decision 19): the contracts list it, a declared seed that reads it
   * hasn't ended, or seed records rejected from it are recorded and `force`
   * isn't set.
   */
  dropRefusal(name: string, force: boolean): CallResult | undefined {
    if (this.#topics.has(name)) return fail('invalid', `${name} is in the contracts`);
    for (const t of this.#topics.values()) {
      if (t.def.seed?.from.name !== name) continue;
      if (!seedDone(this.#engine, t.def.name))
        return fail('seed_pending', `${t.def.name} still seeds from ${name}`);
      if (!force && (this.#engine.committed(t.def.name, SEED_REJECTED) ?? 0) > 0) {
        return fail(
          'invalid',
          `${t.def.name} has rejected seed records from ${name}; pass { force: true } to drop them`,
        );
      }
    }
    return undefined;
  }

  /** Reports rejected seed records, at most `SEED_REPORTS_PER_SEC` a second. */
  #seedReporter(
    topic: string,
    from: string,
  ): (offset: number, v: Extract<SeedVerdict, { ok: false }>) => void {
    let windowStart = -Infinity;
    let sent = 0;
    return (offset, v) => {
      const now = this.#now();
      if (now - windowStart >= 1000) {
        windowStart = now;
        sent = 0;
      }
      if (sent >= SEED_REPORTS_PER_SEC) return;
      sent++;
      this.#onSeed({ kind: 'rejected', topic, from, offset, code: v.code, issues: v.issues });
    };
  }

  /**
   * A seed ended: the topic takes its waiting publishes, then its waiting
   * subscribes. One from `latest` starts where the copied records end, so it
   * gets every publish that waited (ADR 0003, decision 18). `earliest` and
   * `committed` start as on any topic, after those publishes are appended.
   */
  #open(name: string, topic: Topic): void {
    const held = topic.seeding ?? [];
    topic.seeding = undefined;
    this.#ended.delete(name);
    const latest = this.#engine.head(name);
    topic.seededTo = latest;
    this.#publishing.drain(name, topic);
    this.#watches.opened(name);
    for (const h of held) {
      if (this.#conns.get(h.conn.isolateId) !== h.conn) continue; // detached meanwhile
      h.reply(this.#delivery.subscribe(h.conn, name, h, latest));
    }
    if (this.#engine.durable(name)) void this.#engine.flush();
  }
}
