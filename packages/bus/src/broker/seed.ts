import type { BusRecord, ErrorCode, Issue } from '@isoloop/protocol';
import type { LogEngine, NewRecord } from '../engine/types';
import type { AnyTopicDef } from '../contracts/topic';

/** How many source records one step of the seed loop reads before it yields. */
export const SEED_BATCH = 256;

/** What a mapped record became: the stored value, or why it was skipped. */
export type SeedVerdict =
  | { ok: true; value: unknown }
  | { ok: false; code: ErrorCode; issues: Issue[] };

/**
 * Seed progress, kept as committed offsets of reserved consumers on the
 * seeding topic. Offsets are written after the records of the same group
 * commit, so the progress never points past what is on disk (ADR 0003,
 * decision 18: exactly once). Absent until the first batch is saved.
 */
export const SEED_FROM = 'isoloop:seed:from';
/**
 * The seeding topic's head when `SEED_FROM` was saved: the seed's own
 * records after it are copies the next start must not make again. On disk
 * before the seed's first record, so it also marks a seed that started.
 */
export const SEED_HEAD = 'isoloop:seed:head';
/**
 * The seeding topic's head when a failed seed let it open: records from here
 * on are publishes, not copies. `NOT_OPEN` once the seed has resumed.
 */
export const SEED_OPENED = 'isoloop:seed:opened';
const NOT_OPEN = -1;
/** How many records were copied when `SEED_FROM` was saved, all runs together. */
export const SEED_COPIED = 'isoloop:seed:copied';
/** Set when the seed ended: the source's head then. */
export const SEED_DONE = 'isoloop:seed:done';
/** How many source records were rejected, all runs together. */
export const SEED_REJECTED = 'isoloop:seed:rejected';
/** One per rejected source offset; its value is the offset. */
export const SEED_REJECTED_AT = 'isoloop:seed:rejected:';

/** At most this many `rejected` reports per topic per second; the rest only count. */
export const SEED_REPORTS_PER_SEC = 10;

export type SeedCopy = {
  engine: LogEngine;
  /** The seeding topic (v2) and the topic it reads (v1). */
  to: string;
  from: string;
  map: (value: unknown, record: BusRecord) => unknown;
  /** v2's schema and the broker's checks on a mapped value; may be async. */
  accept: (value: unknown) => SeedVerdict | Promise<SeedVerdict>;
  /** Whether `from`'s own seed, which ran before this one, failed: it has records still to come. */
  sourceFailed?: () => boolean;
  /**
   * The seed has ended, with its result, or failed (`undefined`), and only
   * the disk is still to be waited for. Called at that instant, so each
   * source record is either the seed's or comes after it.
   */
  onEnd?: (r: SeedResult | undefined) => void;
  /** A source record was skipped. */
  onReject?: (offset: number, verdict: Extract<SeedVerdict, { ok: false }>) => void;
};

export type SeedResult = { copied: number; rejected: number };

/** Whether a seed into `to` started on this device and hasn't ended. */
export function seedPending(engine: LogEngine, to: string): boolean {
  const started =
    engine.committed(to, SEED_HEAD) !== undefined || engine.committed(to, SEED_FROM) !== undefined;
  return started && !seedDone(engine, to);
}

export function seedDone(engine: LogEngine, to: string): boolean {
  return engine.committed(to, SEED_DONE) !== undefined;
}

/**
 * Topics with a seed, sources before the topics that seed from them, so a
 * chain (v3 from v2 from v1) runs in order. `contracts()` has already refused
 * unknown sources and cycles.
 */
export function seedOrder(topics: readonly AnyTopicDef[]): AnyTopicDef[] {
  const byName = new Map(topics.map((t) => [t.name, t]));
  const out: AnyTopicDef[] = [];
  const seen = new Set<string>();
  const visit = (t: AnyTopicDef): void => {
    if (seen.has(t.name)) return;
    seen.add(t.name);
    const from = t.seed && byName.get(t.seed.from.name);
    if (from) visit(from);
    if (t.seed) out.push(t);
  };
  for (const t of topics) visit(t);
  return out;
}

const issue = (message: string): Issue[] => [{ message, path: [] }];

/** Runs `map`; a throw or a returned promise rejects the record. */
export function mapRecord(
  map: (value: unknown, record: BusRecord) => unknown,
  rec: BusRecord,
): SeedVerdict {
  let mapped: unknown;
  try {
    mapped = map(rec.value, rec);
  } catch (e) {
    return { ok: false, code: 'invalid', issues: issue(`map threw: ${String(e)}`) };
  }
  if (mapped instanceof Promise) {
    // `map` must be synchronous (ADR 0003, decision 18).
    mapped.catch(() => {});
    return { ok: false, code: 'seed_async', issues: issue('map returned a promise') };
  }
  return { ok: true, value: mapped };
}

/**
 * Waits until what was appended and committed so far is on disk. A disk that
 * fails saves nothing after that, so nothing can contradict what it holds:
 * the seed goes on in memory.
 */
const saved = (engine: LogEngine): Promise<void> => engine.flush({ now: true }).catch(() => {});

/** What a seed has saved of its progress, with what this run adds to it. */
class Progress {
  readonly #engine: LogEngine;
  readonly #to: string;
  /** Where the seed's own records end, while publishes follow them. */
  #opened: number | undefined;
  /** Copies made after the last save, before the seed was cut short: still to be met again. */
  #skip: number;
  /** The last source record copied, met again or rejected; -1 before any. */
  #at: number;
  copied: number;
  rejected: number;

  constructor(engine: LogEngine, to: string) {
    this.#engine = engine;
    this.#to = to;
    const opened = engine.committed(to, SEED_OPENED) ?? NOT_OPEN;
    this.#opened = opened === NOT_OPEN ? undefined : opened;
    const head = engine.committed(to, SEED_HEAD) ?? 0;
    this.#skip = this.#end() - head;
    this.#at = engine.committed(to, SEED_FROM) ?? -1;
    this.copied = engine.committed(to, SEED_COPIED) ?? head;
    this.rejected = engine.committed(to, SEED_REJECTED) ?? 0;
  }

  #end(): number {
    return this.#opened ?? this.#engine.head(this.#to);
  }

  /** Marks the seed as started, on disk before its first record. */
  async start(): Promise<void> {
    if (this.#engine.committed(this.#to, SEED_HEAD) !== undefined) return;
    this.#engine.commit(this.#to, SEED_HEAD, this.#engine.head(this.#to));
    await saved(this.#engine);
  }

  /** Saves where the seed is: every source record up to `#at` is copied or rejected. */
  save(): void {
    this.#engine.commit(this.#to, SEED_REJECTED, this.rejected);
    this.#engine.commit(this.#to, SEED_COPIED, this.copied);
    if (this.#at >= 0) this.#engine.commit(this.#to, SEED_FROM, this.#at);
    this.#engine.commit(this.#to, SEED_HEAD, this.#end() - this.#skip);
  }

  reject(source: number): void {
    this.#at = source;
    const at = `${SEED_REJECTED_AT}${source}`;
    if (this.#engine.committed(this.#to, at) !== undefined) return;
    this.#engine.commit(this.#to, at, source);
    this.#engine.commit(this.#to, SEED_REJECTED, ++this.rejected);
  }

  /** The next copy is the first one after publishes: `resume` goes before it. */
  get behindPublishes(): boolean {
    return this.#opened !== undefined && this.#skip === 0;
  }

  /** From here on, what follows the saved head is the seed's again: on disk before the record is. */
  resume(): Promise<void> {
    this.#opened = undefined;
    this.#engine.commit(this.#to, SEED_OPENED, NOT_OPEN);
    this.save();
    return saved(this.#engine);
  }

  copy(rec: BusRecord, value: unknown): void {
    if (this.#skip > 0) this.#skip--;
    else {
      let out: NewRecord = { value, ts: rec.ts, producer: rec.producer };
      if (rec.key !== undefined) out = { ...out, key: rec.key };
      this.#engine.append(this.#to, out);
    }
    // After the append: one that throws copied nothing.
    this.copied++;
    this.#at = rec.offset;
  }

  /**
   * The seed failed, and its topic is about to open. It resumes by source
   * offset, whatever the source's retention drops until then.
   */
  failed(): Promise<void> {
    this.save();
    if (this.#opened === undefined)
      this.#engine.commit(this.#to, SEED_OPENED, this.#engine.head(this.#to));
    return saved(this.#engine);
  }
}

/**
 * Copies `from`'s records into `to` until it reaches `from`'s head, keeping
 * each record's `ts`, `producer` and `key`, and saving progress with every
 * batch. A seed cut short, by a crash or an error, resumes after the last
 * saved source offset; records it appended after that save are recognised and
 * not appended again, since `map` and the schema are pure. Records `map` or
 * `to`'s schema rejects are skipped, reported and recorded. Yields between
 * batches, so other topics carry on.
 *
 * The caller opens `to` when this settles, and not before: by then the disk
 * holds which records are the seed's. Source records that arrive during that
 * last wait are no longer the seed's (`onEnd`).
 */
export async function copySeed(c: SeedCopy): Promise<void> {
  const progress = new Progress(c.engine, c.to);
  try {
    await copyAll(c, progress);
  } catch (e) {
    const marked = progress.failed();
    c.onEnd?.(undefined);
    await marked;
    throw e;
  }
}

async function copyAll(c: SeedCopy, progress: Progress): Promise<void> {
  const { engine, to, from } = c;
  const last = engine.committed(to, SEED_FROM);
  let offset = Math.max(last === undefined ? 0 : last + 1, engine.tail(from));
  await progress.start();
  while (offset < engine.head(from)) {
    if (!engine.readable(from, offset)) {
      // oxlint-disable-next-line no-await-in-loop -- one evicted segment at a time
      await engine.page(from, offset);
    }
    const batch = engine.read(from, offset, SEED_BATCH);
    const end = batch.at(-1);
    if (!end) break;
    for (const rec of batch) {
      const mapped = mapRecord(c.map, rec);
      // oxlint-disable-next-line no-await-in-loop -- records are copied in order
      const verdict = mapped.ok ? await c.accept(mapped.value) : mapped;
      if (!verdict.ok) {
        progress.reject(rec.offset);
        c.onReject?.(rec.offset, verdict);
        continue;
      }
      // oxlint-disable-next-line no-await-in-loop -- once per run
      if (progress.behindPublishes) await progress.resume();
      progress.copy(rec, verdict.value);
    }
    offset = end.offset + 1;
    progress.save();
    // oxlint-disable-next-line no-await-in-loop -- yield between batches
    await new Promise<void>((r) => setTimeout(r, 0));
  }
  if (c.sourceFailed?.()) throw new Error(`${from} is not fully seeded itself`);
  engine.commit(to, SEED_REJECTED, progress.rejected);
  engine.commit(to, SEED_DONE, engine.head(from));
  // No await since the loop saw the source's head: nothing falls in between.
  c.onEnd?.({ copied: progress.copied, rejected: progress.rejected });
  await saved(engine);
}
