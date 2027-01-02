// A seed that fails, or is cut short, and the start after it (#776): what was
// published in between costs no old record.
import type { Grants, SeedEvent } from '@isoloop/protocol';
import * as fc from 'fast-check';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeDisk } from '../../test/fake-disk';
import { connect, flush } from '../../test/memory-port';
import { contracts, topic, unchecked, type AnyTopicDef } from '../contracts/topic';
import { TsEngine } from '../engine/ts-engine';
import { Broker } from './broker';
import { SEED_BATCH, SEED_OPENED } from './seed';

const all: Grants = { publish: ['*'], subscribe: ['*'] };
const keep = { retention: { kind: 'last-n', n: 100_000 }, durability: 'persistent' } as const;

/**
 * Commits in groups as OpfsStorage does: the records, then each topic's
 * offsets in one write. Takes `writes` more writes (a record or a topic's
 * offsets), then none, as when the tab closes; answers `readsLeft` more
 * reads, then fails.
 */
class CutDisk extends FakeDisk {
  writes = Infinity;
  readsLeft = Infinity;
  #records: [string, Uint8Array][] = [];
  #saves = new Map<string, Record<string, number>>();

  /** A new bus: what the last one hadn't written is gone. */
  restart(): void {
    this.#records = [];
    this.#saves.clear();
    this.writes = Infinity;
    this.readsLeft = Infinity;
  }

  override appendBatch(name: string, encoded: Uint8Array[]): void {
    for (const frame of encoded) this.#records.push([name, frame]);
  }

  override saveOffsets(offsets: Record<string, Record<string, number>>): void {
    for (const [name, o] of Object.entries(offsets)) this.#saves.set(name, o);
  }

  /** How long a flush takes, as a real disk's does; 0 for none. */
  flushMs = 0;

  override async flush(): Promise<void> {
    if (this.flushMs > 0) await new Promise((r) => setTimeout(r, this.flushMs));
    for (const [name, frame] of this.#records.splice(0))
      if (this.writes-- > 0) super.appendBatch(name, [frame]);
    for (const [name, o] of this.#saves) if (this.writes-- > 0) super.saveOffsets({ [name]: o });
    this.#saves.clear();
  }

  override readSegment(name: string, from: number): Promise<Uint8Array[]> {
    return this.readsLeft-- > 0 ? super.readSegment(name, from) : Promise.reject(new Error('disk'));
  }
}

/** The old record whose copy makes the engine throw, which fails the seed. */
let failAt: number | undefined;
/** The old record the new topic's schema rejects. */
let rejectAt: number | undefined;
let async = false;

class FailingEngine extends TsEngine {
  override append(...[name, rec, id]: Parameters<TsEngine['append']>): number {
    if (name !== v1.name && rec.value === failAt) throw new Error('append');
    return super.append(name, rec, id);
  }
}

const v1: AnyTopicDef = topic('n.v1', { schema: unchecked<number>(), ...keep });
const second = (follow = false): AnyTopicDef =>
  topic('n.v2', {
    schema: {
      '~standard': {
        version: 1,
        vendor: 'test',
        validate: (value: unknown) => {
          const r = value === rejectAt ? { issues: [{ message: 'no' }] } : { value };
          return async ? Promise.resolve(r) : r;
        },
      },
    },
    ...keep,
    seed: { from: v1, map: (v: unknown) => v, follow },
  });

/** What `name` holds on `disk`, in order. */
async function onDisk(disk: CutDisk, name: string): Promise<unknown[]> {
  const engine = new TsEngine({ storage: disk });
  engine.createTopic({ ...keep, name, requestable: false });
  await engine.restore(await disk.open());
  return engine.read(name, 0, 100_000).map((r) => r.value);
}

/** The bus starts on `disk`. With `evict`, all but the newest 64 records are read back from it. */
async function start(
  disk: CutDisk,
  { topics = [v1, second()], evict = false }: { topics?: AnyTopicDef[]; evict?: boolean } = {},
) {
  disk.restart();
  const engine = new FailingEngine({
    storage: disk,
    ...(evict ? { chunkSize: 64, residentBytes: 1 } : {}),
  });
  const events: SeedEvent[] = [];
  const broker = new Broker({
    contracts: contracts(...topics),
    engine,
    onSeed: (e) => events.push(e),
  });
  await engine.restore(await disk.open());
  const publish = async (name: string, ...out: unknown[]): Promise<void> => {
    const p = connect(broker, 'P', all);
    await Promise.all(out.map((value) => p.call('publish', { topic: name, value })));
  };
  const done = (): SeedEvent[] => events.filter((e) => e.kind === 'seeded');
  return { broker, engine, publish, done };
}

/** A disk whose v1 holds the numbers 0 to `n` - 1. */
async function diskWith(n: number): Promise<CutDisk> {
  const disk = new CutDisk();
  const { engine } = await start(disk);
  for (let i = 0; i < n; i++) engine.append(v1.name, { value: i, ts: i, producer: 'old' });
  await engine.flush();
  return disk;
}

const upTo = (n: number): number[] => Array.from({ length: n }, (_, i) => i);
const numbers = (values: unknown[]): unknown[] => values.filter((v) => typeof v === 'number');
const others = (values: unknown[]): unknown[] => values.filter((v) => typeof v !== 'number');

beforeEach(() => {
  failAt = rejectAt = undefined;
  async = false;
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
});

const N = SEED_BATCH * 2 + 88;

describe('a seed that failed resumes at the next start', () => {
  it('a disk read fails partway: nothing published since costs an old record', async () => {
    const disk = await diskWith(N);
    const one = await start(disk, { evict: true });
    disk.readsLeft = 2;
    await Promise.all([one.broker.seed(), one.publish('n.v2', 'a', 'b', 'c')]);
    expect(one.engine.head('n.v2')).toBe(64 * 2 + 3);
    expect(one.done()).toEqual([]);

    const two = await start(disk);
    await two.broker.seed();
    const got = await onDisk(disk, 'n.v2');
    expect(numbers(got)).toEqual(upTo(N));
    expect(others(got)).toEqual(['a', 'b', 'c']);
    expect(two.done()).toEqual([{ kind: 'seeded', topic: 'n.v2', copied: N, rejected: 0 }]);
  });

  it('the first disk read fails: the seed starts again over what was published', async () => {
    const disk = await diskWith(N);
    const one = await start(disk, { evict: true });
    disk.readsLeft = 0;
    await Promise.all([one.broker.seed(), one.publish('n.v2', 'a')]);

    const two = await start(disk);
    await two.broker.seed();
    expect(await onDisk(disk, 'n.v2')).toEqual(['a', ...upTo(N)]);
    expect(two.done()).toMatchObject([{ copied: N }]);
    expect(two.broker.dropRefusal(v1.name, false)).toMatchObject({ error: { code: 'invalid' } });
    expect(
      (await start(disk, { topics: [second()] })).broker.dropRefusal(v1.name, false),
    ).toBeUndefined();
  });

  it('an error inside a batch, gone at the next start: the rest is copied', async () => {
    const disk = await diskWith(N);
    failAt = SEED_BATCH + 10;
    const ten = upTo(10).map((i) => `p${i}`);
    const one = await start(disk);
    await Promise.all([one.broker.seed(), one.publish('n.v2', ...ten)]);
    expect(console.warn).toHaveBeenCalledOnce();

    failAt = undefined;
    const two = await start(disk);
    await two.broker.seed();
    const got = await onDisk(disk, 'n.v2');
    expect(numbers(got)).toEqual(upTo(N));
    expect(others(got)).toEqual(ten);
    expect(two.done()).toMatchObject([{ copied: N, rejected: 0 }]);
  });

  it('resumes at the record it failed on, when the old topic lost copied ones since', async () => {
    const from = topic('k.v1', {
      schema: unchecked<number>(),
      retention: { kind: 'compacted' },
      durability: 'persistent',
    });
    const to = topic('k.v2', {
      schema: unchecked<unknown>(),
      ...keep,
      seed: { from, map: (v: unknown) => v },
    });
    const topics = [from, to];
    const disk = new CutDisk();
    const zero = await start(disk, { topics });
    for (const i of upTo(N))
      zero.engine.append(from.name, { key: `k${i}`, value: i, ts: i, producer: 'old' });
    await zero.engine.flush();

    failAt = SEED_BATCH + 44;
    const one = await start(disk, { topics });
    await one.broker.seed();
    // New values for the keys copied since the last whole batch: compaction drops the old ones.
    const p = connect(one.broker, 'P', all);
    await Promise.all(
      upTo(44).map((i) =>
        p.call('publish', { topic: from.name, key: `k${SEED_BATCH + i}`, value: N + i }),
      ),
    );

    failAt = undefined;
    const two = await start(disk, { topics });
    await two.broker.seed();
    const keys = new Set(two.engine.read(to.name, 0, 100_000).map((r) => r.key));
    expect(upTo(N).filter((i) => !keys.has(`k${i}`))).toEqual([]);
  });

  it('with follow, a record sent to the old topic in between arrives at once and costs no old one', async () => {
    const topics = [v1, second(true)];
    const disk = await diskWith(N);
    failAt = 5;
    const one = await start(disk, { topics });
    await one.broker.seed();
    await one.publish(v1.name, N, N + 1);
    await flush();
    expect(one.engine.read('n.v2', 5, 10).map((r) => r.value)).toEqual([N, N + 1]);

    failAt = undefined;
    const two = await start(disk, { topics });
    await two.broker.seed();
    const got = new Set(await onDisk(disk, 'n.v2'));
    expect(upTo(N + 2).filter((i) => !got.has(i))).toEqual([]);
  });

  it('a chain: the third topic waits for the records the second still misses', async () => {
    const v2 = second();
    const v3 = topic('n.v3', {
      schema: unchecked<unknown>(),
      ...keep,
      seed: { from: v2, map: (v: unknown) => v },
    });
    const disk = await diskWith(N);
    failAt = 300;
    const one = await start(disk, { topics: [v1, v2, v3] });
    await Promise.all([one.broker.seed(), one.publish('n.v3', 'x')]);
    expect(one.done()).toEqual([]);

    failAt = undefined;
    const two = await start(disk, { topics: [v1, v2, v3] });
    await two.broker.seed();
    const got = await onDisk(disk, 'n.v3');
    expect(numbers(got)).toEqual(upTo(N));
    expect(others(got)).toEqual(['x']);
    expect(two.done()).toMatchObject([
      { topic: 'n.v2', copied: N },
      { topic: 'n.v3', copied: N },
    ]);
  });
});

// The disk takes the seed's start mark and its records, then one more write.
// It has to be the seed's own: with a publish there, the next start would take
// that publish for a copy.
describe('what is on disk before the first publish', () => {
  it('that the seed ended: the next start does not run it again', async () => {
    const disk = await diskWith(N);
    const one = await start(disk);
    disk.writes = 1 + N + 1;
    await Promise.all([one.broker.seed(), one.publish('n.v2', 'a', 'b', 'c')]);

    const two = await start(disk);
    await two.broker.seed();
    expect(two.done()).toEqual([]);
    expect(await onDisk(disk, 'n.v2')).toEqual(upTo(N));
  });

  it('where a failed seed stopped: the next start copies the rest', async () => {
    const disk = await diskWith(N);
    failAt = 300;
    const one = await start(disk);
    disk.writes = 1 + 300 + 1;
    await Promise.all([one.broker.seed(), one.publish('n.v2', 'a', 'b', 'c')]);

    failAt = undefined;
    const two = await start(disk);
    expect(two.engine.committed('n.v2', SEED_OPENED)).toBe(300);
    await two.broker.seed();
    expect(await onDisk(disk, 'n.v2')).toEqual(upTo(N));
    expect(two.done()).toMatchObject([{ copied: N }]);
  });
});

/** Sends the next number to `name` every 2 ms until `until`. */
const keepSending = async (
  bus: Awaited<ReturnType<typeof start>>,
  name: string,
  until: () => boolean,
): Promise<number> => {
  const calls: Promise<void>[] = [];
  let n = N;
  while (!until()) {
    calls.push(bus.publish(name, n++));
    // oxlint-disable-next-line no-await-in-loop -- one every 2 ms
    await new Promise((r) => setTimeout(r, 2));
  }
  await Promise.all(calls);
  return n;
};

describe('a slow disk: old-topic records sent while the seed runs', () => {
  it.each([[false], [true]])(
    'follow: %s: each one sent before the seed ended is in the new topic once',
    async (follow) => {
      const disk = await diskWith(N);
      disk.flushMs = 10;
      const bus = await start(disk, { topics: [v1, second(follow)] });
      const run = bus.broker.seed();
      const sent = await keepSending(bus, v1.name, () => bus.done().length > 0);
      await run;
      await flush();
      expect(sent).toBeGreaterThan(N);
      expect(bus.engine.read('n.v2', 0, 100_000).map((r) => r.value)).toEqual(upTo(sent));
    },
  );

  it('with follow, those sent between the end of the seed and the opening arrive after the waiting publishes', async () => {
    const disk = await diskWith(N);
    disk.flushMs = 20;
    const bus = await start(disk, { topics: [v1, second(true)] });
    let open = false;
    const run = bus.broker.seed().then(() => (open = true));
    const waiting = bus.publish('n.v2', 'a');
    await vi.waitUntil(() => bus.done().length > 0, { interval: 1 });
    const late = bus.publish(v1.name, N, N + 1);
    await flush();
    expect(open).toBe(false);
    expect(bus.engine.head('n.v2')).toBe(N);
    await Promise.all([run, waiting, late]);
    await flush();
    expect(bus.engine.read('n.v2', N, 10).map((r) => r.value)).toEqual(['a', N, N + 1]);
  });

  it('with follow, those sent while a failed seed saves where it stopped arrive in the same run', async () => {
    const disk = await diskWith(N);
    disk.flushMs = 20;
    failAt = 300;
    const bus = await start(disk, { topics: [v1, second(true)] });
    let open = false;
    const run = bus.broker.seed().then(() => (open = true));
    await vi.waitUntil(() => bus.engine.committed('n.v2', SEED_OPENED) === 300, { interval: 1 });
    const late = bus.publish(v1.name, N);
    await flush();
    expect(open).toBe(false);
    await Promise.all([run, late]);
    await flush();
    expect(bus.engine.read('n.v2', 300, 10).map((r) => r.value)).toEqual([N]);
  });
});

describe('a seed cut short resumes at the next start', () => {
  it.each([
    ['within the first batch, async schema', true, 45],
    ['after the first batch’s records, before its progress', false, SEED_BATCH],
  ])('%s', async (_, slow, copied) => {
    async = slow;
    const disk = await diskWith(N);
    const one = await start(disk);
    // The seed's own mark, then `copied` records.
    disk.writes = 1 + copied;
    await one.broker.seed();

    const two = await start(disk);
    expect(two.engine.head('n.v2')).toBe(copied);
    await two.broker.seed();
    expect(await onDisk(disk, 'n.v2')).toEqual(upTo(N));
    expect(two.done()).toMatchObject([{ copied: N }]);
    expect(
      (await start(disk, { topics: [second()] })).broker.dropRefusal(v1.name, false),
    ).toBeUndefined();
  });

  it('rejected records of the batch it was cut in still need { force: true } to drop', async () => {
    rejectAt = 3;
    const disk = await diskWith(20);
    const one = await start(disk);
    disk.writes = 12;
    await one.broker.seed();

    const two = await start(disk);
    await two.broker.seed();
    expect(await onDisk(disk, 'n.v2')).toEqual(upTo(20).filter((i) => i !== 3));
    expect(two.done()).toMatchObject([{ copied: 19, rejected: 1 }]);
    const three = await start(disk, { topics: [second()] });
    expect(three.broker.dropRefusal(v1.name, false)).toMatchObject({ error: { code: 'invalid' } });
    expect(three.broker.dropRefusal(v1.name, true)).toBeUndefined();
  });

  it('topics that keep every record, any run of failures, cuts and publishes: each old record once, in order, and no publish of an uncut start lost', async () => {
    const session = fc.record({
      /** The write the disk stops at, if it does. */
      cut: fc.option(fc.integer({ min: 0, max: N + 20 }), { nil: undefined }),
      /** The record whose copy fails the seed, if one does. */
      fail: fc.option(fc.nat(N - 1), { nil: undefined }),
      publishes: fc.nat(4),
    });
    await fc.assert(
      fc.asyncProperty(fc.array(session, { maxLength: 4 }), async (sessions) => {
        const disk = await diskWith(N);
        const kept: string[] = [];
        let id = 0;
        for (const s of sessions) {
          failAt = s.fail;
          // oxlint-disable-next-line no-await-in-loop -- one start after another
          const bus = await start(disk);
          disk.writes = s.cut ?? Infinity;
          const out = Array.from({ length: s.publishes }, () => `p${id++}`);
          // oxlint-disable-next-line no-await-in-loop -- one start after another
          await Promise.all([bus.broker.seed(), bus.publish('n.v2', ...out)]);
          if (s.cut === undefined) kept.push(...out);
        }
        failAt = undefined;
        const last = await start(disk);
        await last.broker.seed();
        const got = await onDisk(disk, 'n.v2');
        expect(numbers(got)).toEqual(upTo(N));
        expect(others(got).filter((v) => kept.some((k) => k === v))).toEqual(kept);
        expect(new Set(got).size).toBe(got.length);
        for (const e of last.done()) expect(e).toMatchObject({ copied: N, rejected: 0 });
      }),
      { numRuns: 60 },
    );
  }, 60_000);
});
