import { mkdir, writeFile } from 'node:fs/promises';
import type { Grants } from '@isoloop/protocol';
import { describe, expect, it } from 'vitest';
import { Broker } from '../../packages/bus/src/broker/broker.ts';
import { SNAPSHOT_GRACE_MS } from '../../packages/bus/src/broker/watch.ts';
import { contracts, topic, unchecked } from '../../packages/bus/src/contracts/topic.ts';
import { TsEngine } from '../../packages/bus/src/engine/ts-engine.ts';
import { FakeDisk } from '../../packages/bus/test/fake-disk.ts';
import { connect } from '../../packages/bus/test/memory-port.ts';

/**
 * Records read from the log to wake a suspended watcher (M8 Watchers W2,
 * ADR 0023 points 45 and 46; plan *Decisions (W2)*, 7). The retained log
 * grows from 1,000 to 100,000 records; the keys and the records appended
 * while the watcher sleeps stay the same. The bus core alone, in one Node
 * process, with a fake disk for the persistent topic.
 *
 * Records read is a count, the same on every machine, so it's asserted. The
 * time each wake took is reported, never asserted.
 */
const LOG_LENGTHS = [1_000, 10_000, 100_000] as const;
/** Keys in the retained log, and so in the snapshot map. */
const KEYS = 100;
/** Records appended while the watcher sleeps. */
const ASLEEP = 1_000;

const value = { price: 101.25, size: 3, venue: 'x'.repeat(40) };
const retention = { kind: 'last-n', n: 200_000 } as const;
const prices = topic('prices.v1', { schema: unchecked<typeof value>(), retention });
const saved = topic('saved.v1', {
  schema: unchecked<typeof value>(),
  retention,
  durability: 'persistent',
});
const all: Grants = { publish: ['*'], subscribe: ['*'] };
const key = (i: number): string => `k${i % KEYS}`;

type Bus = {
  broker: Broker;
  woken: string[];
  /** Publishes `n` records on `t`, record `i` under `keyOf(i)`. */
  pubMany: (t: string, n: number, keyOf: (i: number) => string) => Promise<void>;
  /** Moves the clock on and runs the timers that came due. */
  tick: (ms: number) => void;
};

function bus(engine: TsEngine = new TsEngine()): Bus {
  let now = 0;
  const timers: { fn: () => void; at: number }[] = [];
  const woken: string[] = [];
  const broker = new Broker({
    contracts: contracts(prices, saved),
    engine,
    now: () => now,
    timers: { set: (fn, ms) => void timers.push({ fn, at: now + ms }) },
    onWake: (id) => woken.push(id),
  });
  return {
    broker,
    woken,
    async pubMany(t, n, keyOf) {
      await Promise.all(
        Array.from({ length: n }, (_, i) => broker.publish({ kind: 'host' }, t, keyOf(i), value)),
      );
    },
    tick(ms) {
      now += ms;
      for (const t of timers.splice(0)) {
        if (t.at <= now) t.fn();
        else timers.push(t);
      }
    },
  };
}

/** A bus on `disk`, restored from what the last one wrote, as after a crash. */
async function boot(disk: FakeDisk): Promise<Bus> {
  const engine = new TsEngine({ storage: disk });
  const b = bus(engine);
  await engine.restore(await disk.open());
  return b;
}

/** Suspends `id` the way the host does: headless (woken by the bus) or visual. */
function suspend(broker: Broker, id: string, headless: boolean): void {
  broker.detach(id, true, { wake: headless, suspended: true });
}

/** Starts `id`'s watch on `t` and suspends it, past the snapshot grace. */
async function watchAndSleep(
  b: Bus,
  id: string,
  t: string,
  opts: { keys?: string[]; headless: boolean },
): Promise<void> {
  const iso = connect(b.broker, id, all);
  await iso.call('watch', { topic: t, ...(opts.keys ? { keys: opts.keys } : {}) });
  suspend(b.broker, id, opts.headless);
  b.tick(SNAPSHOT_GRACE_MS * 2);
}

/** Wakes `id` (a new worker, a new connection) and watches `t` again: records read and ms. */
async function wake(
  b: Bus,
  id: string,
  t: string,
  keys?: string[],
): Promise<{ reads: number; ms: number }> {
  const before = b.broker.watchReads(t);
  const t0 = performance.now();
  const iso = connect(b.broker, id, all);
  await iso.call('watch', { topic: t, ...(keys ? { keys } : {}) });
  const ms = performance.now() - t0;
  return { reads: b.broker.watchReads(t) - before, ms };
}

type Row = { case: string; log: number; reads: number; expected: number; ms: number };
const rows: Row[] = [];

function report(row: Row): void {
  rows.push(row);
  process.stdout.write(
    `${row.case.padEnd(32)} log ${row.log.toLocaleString('en').padStart(7)}  records read ${row.reads.toLocaleString('en').padStart(7)}  ${row.ms.toFixed(1).padStart(7)} ms\n`,
  );
}

describe('records read on wake', () => {
  for (const log of LOG_LENGTHS) {
    it(`headless sleeper, every key, log of ${log}`, async () => {
      const b = bus();
      await b.pubMany('prices.v1', log, key);
      await watchAndSleep(b, 'A', 'prices.v1', { headless: true });
      await b.pubMany('prices.v1', ASLEEP, key);
      expect(b.woken).toEqual(['A']);
      const { reads, ms } = await wake(b, 'A', 'prices.v1');
      // The map's keys read back by offset, plus the records since it was caught up.
      const expected = KEYS + ASLEEP;
      report({ case: 'headless, every key', log, reads, expected, ms });
      expect(reads).toBe(expected);
    });

    it(`keyed sleeper through heavy traffic on other keys, log of ${log}`, async () => {
      const b = bus();
      await b.pubMany('prices.v1', log, key);
      await watchAndSleep(b, 'A', 'prices.v1', { keys: ['k0'], headless: true });
      const lookups = b.broker.sleeperKeyLookups();
      // Every key but its own: no wake, one lookup per record.
      await b.pubMany('prices.v1', ASLEEP, (i) => `k${(i % (KEYS - 1)) + 1}`);
      expect(b.woken).toEqual([]);
      await b.pubMany('prices.v1', 1, () => 'k0');
      expect(b.woken).toEqual(['A']);
      expect(b.broker.sleeperKeyLookups() - lookups).toBe(ASLEEP + 1);
      const { reads, ms } = await wake(b, 'A', 'prices.v1', ['k0']);
      // Its one key read back by offset, plus the records since the map was
      // caught up: the map catches every key up, whatever the watch's keys.
      const expected = 1 + ASLEEP + 1;
      report({ case: 'keyed, heavy traffic', log, reads, expected, ms });
      expect(reads).toBe(expected);
    });

    it(`visual isolate, log of ${log}`, async () => {
      const b = bus();
      await b.pubMany('prices.v1', log, key);
      await watchAndSleep(b, 'V', 'prices.v1', { headless: false });
      await b.pubMany('prices.v1', ASLEEP, key);
      // A visual isolate is woken by the host, not by the bus.
      expect(b.woken).toEqual([]);
      const { reads, ms } = await wake(b, 'V', 'prices.v1');
      const expected = KEYS + ASLEEP;
      report({ case: 'visual', log, reads, expected, ms });
      expect(reads).toBe(expected);
    });

    it(`reads the retained log on the first wake after a bus restart, not on the next, log of ${log}`, async () => {
      const disk = new FakeDisk();
      const first = await boot(disk);
      await first.pubMany('saved.v1', log, key);
      await watchAndSleep(first, 'A', 'saved.v1', { headless: true });
      await first.pubMany('saved.v1', ASLEEP, key);
      // The restarted bus has no snapshot map: it reads every retained record
      // once (point 45), so this one grows with the log.
      const after = await boot(disk);
      const once = await wake(after, 'A', 'saved.v1');
      const retained = log + ASLEEP;
      report({
        case: 'first wake after a restart',
        log,
        reads: once.reads,
        expected: retained,
        ms: once.ms,
      });
      expect(once.reads).toBe(retained);
      suspend(after.broker, 'A', true);
      after.tick(SNAPSHOT_GRACE_MS * 2);
      await after.pubMany('saved.v1', ASLEEP, key);
      const next = await wake(after, 'A', 'saved.v1');
      const flat = KEYS + ASLEEP;
      report({
        case: 'next wake after a restart',
        log,
        reads: next.reads,
        expected: flat,
        ms: next.ms,
      });
      expect(next.reads).toBe(flat);
    });
  }

  it('writes the figures to bench-results', async () => {
    await mkdir('bench-results', { recursive: true });
    await writeFile(
      'bench-results/bus-wake.json',
      `${JSON.stringify({ keys: KEYS, asleep: ASLEEP, rows }, null, 2)}\n`,
    );
    expect(rows).toHaveLength(LOG_LENGTHS.length * 5);
  });
});
