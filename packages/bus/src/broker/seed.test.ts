import type { Grants } from '@isoloop/protocol';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { connect, fakeIsolate, flush } from '../../test/memory-port';
import { Broker, type BrokerOptions } from './broker';
import { TsEngine } from '../engine/ts-engine';
import type { SeedEvent } from '@isoloop/protocol';
import { SEED_BATCH, SEED_DONE, SEED_FROM, SEED_HEAD, SEED_REJECTED } from './seed';
import { contracts, topic, topicConfig, unchecked, type AnyTopicDef } from '../contracts/topic';

const all: Grants = { publish: ['*'], subscribe: ['*'] };

const v1 = topic('cart.items.v1', {
  schema: unchecked<{ sku: string }>(),
  retention: { kind: 'last-n', n: 100_000 },
});
const v2 = topic('cart.items.v2', {
  schema: z.object({ sku: z.string(), qty: z.number() }),
  retention: { kind: 'last-n', n: 100_000 },
  seed: { from: v1, map: (v: { sku: string }) => ({ sku: v.sku, qty: 1 }) },
});
const other = topic('notes.v1', {
  schema: unchecked<string>(),
  retention: { kind: 'last-n', n: 10 },
});

/** A broker whose engine already holds `n` v1 records, as if restored from disk. */
function setup(n: number, topics: AnyTopicDef[] = [v1, v2, other]) {
  const engine = new TsEngine();
  const events: SeedEvent[] = [];
  const broker = new Broker({
    contracts: contracts(...topics),
    engine,
    now: () => 5,
    onSeed: (e) => events.push(e),
  });
  for (let i = 0; i < n; i++)
    engine.append(v1.name, { value: { sku: `s${i}` }, ts: 100 + i, producer: 'old' });
  return { broker, engine, events };
}

describe('seeding: state and buffering', () => {
  it('copies v1 through map and v2’s schema, keeping ts and producer', async () => {
    const { broker } = setup(3);
    await broker.seed();
    const a = connect(broker, 'A', all);
    a.send({ v: 1, t: 'subscribe', p: { topic: v2.name, from: 'earliest' } });
    await flush();
    expect(a.records(v2.name)).toEqual([
      { offset: 0, value: { sku: 's0', qty: 1 }, ts: 100, producer: 'old' },
      { offset: 1, value: { sku: 's1', qty: 1 }, ts: 101, producer: 'old' },
      { offset: 2, value: { sku: 's2', qty: 1 }, ts: 102, producer: 'old' },
    ]);
  });

  it('v2 publishes during the seed land after the history; v2 subscribers get nothing until it ends', async () => {
    const n = SEED_BATCH * 3; // several batches, under the 1,000-record inbox credit
    const { broker } = setup(n);
    const seeded = broker.seed();
    const a = connect(broker, 'A', all);
    const sub = a.call('subscribe', { topic: v2.name, from: 'earliest' });
    let acked = false;
    const pub = a.call('publish', { topic: v2.name, value: { sku: 'new', qty: 2 } }).then((r) => {
      acked = true;
      return r;
    });
    await flush();
    // Still seeding: nothing delivered, the publish waits.
    expect(a.records(v2.name)).toEqual([]);
    expect(acked).toBe(false);
    await seeded;
    expect(await pub).toEqual({ ok: true, value: { offset: n } });
    expect(await sub).toMatchObject({ ok: true, value: { from: 0 } });
    await flush();
    const got = a.values(v2.name);
    expect(got).toHaveLength(n + 1);
    expect(got.at(0)).toEqual({ sku: 's0', qty: 1 });
    expect(got.at(-1)).toEqual({ sku: 'new', qty: 2 });
  });

  it('other topics don’t wait for the seed', async () => {
    const { broker } = setup(SEED_BATCH * 4);
    const seeded = broker.seed();
    const a = connect(broker, 'A', all);
    expect(await a.call('publish', { topic: other.name, value: 'x' })).toEqual({
      ok: true,
      value: { offset: 0 },
    });
    a.send({ v: 1, t: 'subscribe', p: { topic: other.name, from: 'earliest' } });
    await flush();
    expect(a.values(other.name)).toEqual(['x']);
    await seeded;
  });

  it('does nothing when v1 is empty or v2 already has records', async () => {
    const empty = setup(0);
    await empty.broker.seed();
    expect(empty.engine.head(v2.name)).toBe(0);

    const { broker, engine } = setup(2);
    engine.append(v2.name, { value: { sku: 'mine', qty: 9 }, ts: 1, producer: 'p' });
    await broker.seed();
    expect(engine.head(v2.name)).toBe(1);
  });

  it('a subscribe that is unsubscribed before the seed ends is answered and dropped', async () => {
    const { broker } = setup(SEED_BATCH * 4);
    const seeded = broker.seed();
    const a = connect(broker, 'A', all);
    const sub = a.call('subscribe', { topic: v2.name, from: 'earliest' });
    expect(await a.call('unsubscribe', { topic: v2.name })).toEqual({ ok: true, value: null });
    expect(await sub).toMatchObject({ ok: false, error: { code: 'invalid' } });
    await seeded;
    await flush();
    expect(a.records(v2.name)).toEqual([]);
  });

  it('seeds chain: v3 from v2 from v1, in order', async () => {
    const v3 = topic('cart.items.v3', {
      schema: unchecked<{ sku: string; qty: number; v: 3 }>(),
      retention: { kind: 'last-n', n: 100_000 },
      seed: { from: v2, map: (v: { sku: string; qty: number }) => ({ ...v, v: 3 as const }) },
    });
    const { broker, engine } = setup(2, [v3, v1, v2]);
    await broker.seed();
    expect(engine.read(v3.name, 0, 10).map((r) => r.value)).toEqual([
      { sku: 's0', qty: 1, v: 3 },
      { sku: 's1', qty: 1, v: 3 },
    ]);
  });
});

const numsOld = topic('nums.v1', {
  schema: unchecked<number>(),
  retention: { kind: 'last-n', n: 100 },
});

/**
 * `nums.v2` seeding from five records, 0 to 4, and retaining `retained`.
 * `before` runs ahead of the seed: what an earlier start left.
 */
const nums = (
  retained: number | AnyTopicDef['retention'],
  o: Pick<Partial<AnyTopicDef>, 'schema'> & { follow?: boolean; more?: AnyTopicDef[] } & Partial<
      Pick<BrokerOptions, 'timers' | 'delivery' | 'durable' | 'now'>
    > & { before?: (engine: TsEngine) => void } = {},
) => {
  const { schema = unchecked<number>(), follow = false, more = [], before, ...opts } = o;
  const to: AnyTopicDef = topic('nums.v2', {
    schema,
    reply: unchecked<number>(),
    retention: typeof retained === 'number' ? { kind: 'last-n', n: retained } : retained,
    seed: { from: numsOld, map: (v: unknown) => v, follow },
  });
  const engine = new TsEngine(opts.now ? { now: opts.now } : {});
  const broker = new Broker({ contracts: contracts(numsOld, to, ...more), engine, ...opts });
  for (let i = 0; i < 5; i++)
    engine.append(numsOld.name, { value: i, ts: i, producer: 'old', key: `k${i}` });
  before?.(engine);
  const seeded = broker.seed();
  const p = connect(broker, 'P', all);
  const send = (name: string, ...values: number[]) =>
    Promise.all(
      values.map((value) => p.call('publish', { topic: name, value, key: `k${value % 10}` })),
    );
  return {
    broker,
    engine,
    seeded,
    join: (id: string, start: string, group?: string, name = to.name) => {
      const iso = connect(broker, id, all);
      const ask = { topic: name, from: start, ...(group ? { group } : {}) };
      return { iso, sub: iso.call('subscribe', ask), got: () => iso.values(name) };
    },
    send,
    publish: (...values: number[]) => send(to.name, ...values),
  };
};
const gaps = (iso: ReturnType<typeof connect>) =>
  iso.inbox.flatMap((m) => (m.t === 'deliver' && m.p.gap ? [m.p.gap] : []));

/** An earlier start copied 0 to 2 before it was cut short. */
const cutShort = (engine: TsEngine): void => {
  for (let i = 0; i < 3; i++) engine.append('nums.v2', { value: i, ts: i, producer: 'old' });
  engine.commit('nums.v2', SEED_FROM, 2);
  engine.commit('nums.v2', SEED_HEAD, 3);
};

describe('seeding: where a waiting subscriber starts', () => {
  it('from latest: after the history, with every publish that waited, once', async () => {
    const t = nums(100);
    const a = t.join('A', 'latest');
    const sent = t.publish(10, 11);
    const b = t.join('B', 'latest'); // after the publishes: they still waited for the seed
    await Promise.all([t.seeded, sent]);
    expect(await a.sub).toEqual({ ok: true, value: { from: 5 } });
    expect(await b.sub).toEqual({ ok: true, value: { from: 5 } });
    await t.publish(12);
    await vi.waitFor(() => expect(a.got()).toEqual([10, 11, 12]));
    expect(b.got()).toEqual([10, 11, 12]);
  });

  it('a request sent during the seed reaches a responder from latest, and is answered', async () => {
    const ask = topic('ask.v2', {
      schema: unchecked<{ sku: string }>(),
      reply: unchecked<string>(),
      retention: { kind: 'last-n', n: 100 },
      seed: { from: v1, map: (v: { sku: string }) => v },
    });
    const { broker } = setup(3, [v1, ask]);
    const seeded = broker.seed();
    const r = connect(broker, 'R', all);
    void r.call('subscribe', { topic: ask.name, from: 'latest' });
    const answer = connect(broker, 'C', all).call('request', {
      topic: ask.name,
      value: { sku: 'new' },
      timeoutMs: 1000,
    });
    await seeded;
    await vi.waitFor(() => expect(r.values(ask.name)).toEqual([{ sku: 'new' }]));
    await r.call('reply', { topic: ask.name, offset: 3, value: 'yes' });
    expect(await answer).toEqual({ ok: true, value: 'yes' });
  });

  it('a group from latest shares the publishes that waited', async () => {
    const t = nums(100);
    const a = t.join('A', 'latest', 'g');
    const b = t.join('B', 'latest', 'g');
    await Promise.all([t.seeded, t.publish(10, 11)]);
    await vi.waitFor(() => expect([...a.got(), ...b.got()]).toHaveLength(2));
    expect(new Set([...a.got(), ...b.got()])).toEqual(new Set([10, 11]));
  });

  it('async schemas: from latest gets a publish still validating when the seed ends', async () => {
    const slow: AnyTopicDef['schema'] = {
      '~standard': {
        version: 1,
        vendor: 'test',
        validate: async (value: unknown) => {
          await new Promise((r) => setTimeout(r, value === 11 ? 50 : 0));
          return { value };
        },
      },
    };
    const t = nums(100, { schema: slow });
    const a = t.join('A', 'latest');
    const e = t.join('E', 'earliest');
    await Promise.all([t.seeded, t.publish(10, 11, 12)]);
    await vi.waitFor(() => expect(a.got()).toEqual([10, 11, 12]));
    expect(e.got()).toEqual([0, 1, 2, 3, 4, 10, 11, 12]);
  });

  it('a seed that fails: from latest gets the publishes that waited', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const t = nums(100);
    vi.spyOn(t.engine, 'read').mockImplementationOnce(() => {
      throw new Error('disk');
    });
    const a = t.join('A', 'latest');
    await Promise.all([t.seeded, t.publish(10)]);
    await vi.waitFor(() => expect(a.got()).toEqual([10]));
    expect(warn).toHaveBeenCalledOnce();
    warn.mockRestore();
  });

  it('one that unsubscribes or disconnects during the seed gets nothing; the others do', async () => {
    const t = nums(100);
    const a = t.join('A', 'latest');
    const b = t.join('B', 'latest');
    const c = t.join('C', 'latest');
    const sent = t.publish(10);
    a.iso.send({ v: 1, t: 'unsubscribe', p: { topic: 'nums.v2' } });
    t.broker.detach('B', true);
    await Promise.all([t.seeded, sent]);
    await vi.waitFor(() => expect(c.got()).toEqual([10]));
    expect([a.got(), b.got()]).toEqual([[], []]);
  });

  it.each([
    ['earliest', undefined],
    ['committed', undefined],
    ['earliest', 'g'],
  ])(
    'from %s (group %s) on a full topic: starts at the oldest retained record, with no gap',
    async (from, group) => {
      const t = nums(5);
      const a = t.join('A', from, group);
      await Promise.all([t.seeded, t.publish(10, 11)]);
      expect(await a.sub).toMatchObject({ ok: true, value: { from: 2 } });
      await vi.waitFor(() => expect(a.got()).toEqual([2, 3, 4, 10, 11]));
      expect(gaps(a.iso)).toEqual([]);
    },
  );

  it('from latest, when more publishes waited than the topic retains: a gap, then the rest', async () => {
    const t = nums(5);
    const a = t.join('A', 'latest');
    await Promise.all([t.seeded, t.publish(10, 11, 12, 13, 14, 15, 16)]);
    await vi.waitFor(() => expect(a.got()).toEqual([12, 13, 14, 15, 16]));
    expect(gaps(a.iso)).toEqual([{ from: 5, to: 6 }]);
  });

  it.each([['earliest'], ['committed']])(
    'from %s, when more publishes waited than the topic retains: the retained ones, with no gap',
    async (from) => {
      const t = nums(5);
      const a = t.join('A', from);
      await Promise.all([t.seeded, t.publish(10, 11, 12, 13, 14, 15, 16)]);
      expect(await a.sub).toEqual({ ok: true, value: { from: 7 } });
      await vi.waitFor(() => expect(a.got()).toEqual([12, 13, 14, 15, 16]));
      expect(gaps(a.iso)).toEqual([]);
    },
  );

  it.each([
    ['latest', 'earliest', [10, 11]],
    ['earliest', 'latest', [0, 1, 2, 3, 4, 10, 11]],
  ])('a group starts where its first member asked: %s, then %s', async (first, second, want) => {
    const t = nums(100);
    const a = t.join('A', first, 'g');
    const b = t.join('B', second, 'g');
    await Promise.all([t.seeded, t.publish(10, 11)]);
    await vi.waitFor(() => expect([...a.got(), ...b.got()]).toHaveLength(want.length));
    expect(new Set([...a.got(), ...b.got()])).toEqual(new Set(want));
  });

  it.each([
    ['latest', 'earliest', [0, 1, 2, 3, 4, 10]],
    ['earliest', 'latest', [10]],
  ])(
    'one connection subscribing twice, %s then %s: the second wins',
    async (first, second, want) => {
      const t = nums(100);
      const a = t.join('A', first);
      void a.iso.call('subscribe', { topic: 'nums.v2', from: second });
      await Promise.all([t.seeded, t.publish(10)]);
      await vi.waitFor(() => expect(a.got()).toEqual(want));
    },
  );

  it('a seed that resumes: from latest starts after the whole history, on a reattached connection too', async () => {
    const t = nums(100, { before: cutShort, durable: () => true });
    const a = t.join('A', 'latest');
    const back = fakeIsolate('B');
    t.broker.attach('B', all, back.port, { reattach: true });
    void back.call('subscribe', { topic: 'nums.v2', from: 'latest' });
    await Promise.all([t.seeded, t.publish(10)]);
    expect(await a.sub).toEqual({ ok: true, value: { from: 5 } });
    await vi.waitFor(() => expect([a.got(), back.values('nums.v2')]).toEqual([[10], [10]]));
    expect(t.engine.read('nums.v2', 0, 100).map((r) => r.value)).toEqual([0, 1, 2, 3, 4, 10]);
  });

  it('a commit wins over latest: a reattached subscriber and a group go on after theirs', async () => {
    const t = nums(100, {
      before: (engine) => {
        cutShort(engine);
        engine.commit('nums.v2', 'A', 0);
        engine.commit('nums.v2', 'group:g', 1);
      },
      durable: () => true,
    });
    const a = fakeIsolate('A');
    t.broker.attach('A', all, a.port, { reattach: true });
    void a.call('subscribe', { topic: 'nums.v2', from: 'latest' });
    const g = t.join('G', 'latest', 'g');
    await Promise.all([t.seeded, t.publish(10)]);
    await vi.waitFor(() => expect(a.values('nums.v2')).toEqual([1, 2, 3, 4, 10]));
    expect(g.got()).toEqual([2, 3, 4, 10]);
  });

  it.each([[false], [true]])(
    'sent to the old topic during the seed (follow: %s): copied once, as history',
    async (follow) => {
      const t = nums(100, { follow });
      const a = t.join('A', 'latest');
      const e = t.join('E', 'earliest');
      // Before the first copied batch ends, so the seed finds it.
      const sent = Promise.all([t.send(numsOld.name, 5), t.publish(10)]);
      await Promise.all([t.seeded, sent]);
      await vi.waitFor(() => expect(a.got()).toEqual([10]));
      expect(e.got()).toEqual([0, 1, 2, 3, 4, 5, 10]);
    },
  );

  it('a chain: from latest on v3 gets what waited on v3; what waited on v2 is v3’s history', async () => {
    const v3: AnyTopicDef = topic('nums.v3', {
      schema: unchecked<number>(),
      retention: { kind: 'last-n', n: 100 },
      seed: {
        // Same name as the topic `nums` builds: a chain is matched by name.
        from: topic('nums.v2', {
          schema: unchecked<number>(),
          retention: { kind: 'last-n', n: 100 },
        }),
        map: (v: unknown) => v,
      },
    });
    const t = nums(100, { more: [v3] });
    const two = t.join('A', 'latest');
    const three = t.join('B', 'latest', undefined, 'nums.v3');
    const all3 = t.join('C', 'earliest', undefined, 'nums.v3');
    await Promise.all([t.seeded, t.publish(10), t.send('nums.v3', 20)]);
    await vi.waitFor(() => expect([two.got(), three.got()]).toEqual([[10], [20]]));
    expect(all3.got()).toEqual([0, 1, 2, 3, 4, 10, 20]);
  });

  it('a compacted topic: from latest gets the publish that replaced a copied key', async () => {
    const t = nums({ kind: 'compacted' });
    const a = t.join('A', 'latest');
    await Promise.all([t.seeded, t.publish(10, 11)]); // keys k0 and k1, as 0 and 1
    t.broker.compact();
    await vi.waitFor(() => expect(a.got()).toEqual([10, 11]));
    expect(gaps(a.iso)).toEqual([]);
    expect(t.engine.read('nums.v2', 0, 100).map((r) => r.value)).toEqual([2, 3, 4, 10, 11]);
  });

  it('a time-retention topic: from latest gets the publishes, with no gap for expired history', async () => {
    const t = nums({ kind: 'time', ms: 1000 }, { now: () => 5000 });
    const a = t.join('A', 'latest');
    const sent = t.publish(10, 11);
    await t.seeded;
    t.broker.compact(); // the copied records keep their old `ts`
    await sent;
    await vi.waitFor(() => expect(a.got()).toEqual([10, 11]));
    expect(gaps(a.iso)).toEqual([]);
    expect(t.engine.tail('nums.v2')).toBe(5);
  });

  it('a request’s timeout runs in the bus from the end of the seed, when it is appended', async () => {
    const timers: { fn: () => void; ms: number }[] = [];
    const t = nums(100, {
      timers: { set: (fn, ms) => void timers.push({ fn, ms }) },
      delivery: { windowMs: 0 },
    });
    const r = t.join('R', 'latest');
    const caller = connect(t.broker, 'C', all);
    const ask = { topic: 'nums.v2', value: 10, timeoutMs: 1 };
    caller.send({ v: 1, t: 'request', id: 'r1', p: ask });
    await flush();
    await t.seeded;
    await vi.waitFor(() => expect(r.got()).toEqual([10]));
    expect(timers.map((x) => x.ms)).toEqual([1]);
    for (const x of timers) x.fn();
    expect(await r.iso.call('reply', { topic: 'nums.v2', offset: 5, value: 1 })).toMatchObject({
      ok: false,
      error: { code: 'timeout' },
    });
  });
});

/** A keyed topic that seeds a, b and c. */
const prices = () => {
  const from = topic('price.v1', {
    schema: unchecked<number>(),
    retention: { kind: 'last-n', n: 100 },
  });
  const to = topic('price.v2', {
    schema: unchecked<number>(),
    retention: { kind: 'last-n', n: 100 },
    seed: { from, map: (v: number) => v },
  });
  const engine = new TsEngine();
  const broker = new Broker({ contracts: contracts(from, to), engine });
  for (const [i, key] of ['a', 'b', 'c'].entries())
    engine.append(from.name, { key, value: i, ts: i, producer: 'old' });
  const p = connect(broker, 'P', all);
  const publish = (key: string, value: number) => p.call('publish', { topic: to.name, key, value });
  return { broker, name: to.name, publish };
};

describe('seeding: watches and taps', () => {
  it('a watch started during the seed gets one snapshot: the history with the waiting publishes over it', async () => {
    const { broker, name, publish } = prices();
    const seeded = broker.seed();
    const w = connect(broker, 'W', all);
    const views = () => w.inbox.flatMap((m) => (m.t === 'view' ? [m.p] : []));
    const l = connect(broker, 'L', all);
    void l.call('subscribe', { topic: name, from: 'latest' });
    expect(await w.call('watch', { topic: name })).toEqual({ ok: true, value: null });
    const sent = Promise.all([publish('a', 10), publish('d', 11)]);
    expect(views()).toEqual([]);
    await Promise.all([seeded, sent]);
    await vi.waitFor(() => expect(views()).toHaveLength(1));
    await flush();
    expect(views()).toHaveLength(1);
    const values = views()[0]?.values ?? [];
    expect(values).toHaveLength(4);
    expect(Object.fromEntries(values.map((v) => [v.key, v.value]))).toEqual({
      a: 10,
      b: 1,
      c: 2,
      d: 11,
    });
  });

  it('a tap gets each waiting publish once, in order, and none of the copied records', async () => {
    const { broker, name, publish } = prices();
    const tapped: [string, number, unknown][] = [];
    broker.tap([name], (t, rec) => tapped.push([t, rec.offset, rec.value]));
    const seeded = broker.seed();
    const l = connect(broker, 'L', all);
    void l.call('subscribe', { topic: name, from: 'latest' });
    const sent = Promise.all([publish('a', 10), publish('d', 11)]);
    expect(tapped).toEqual([]);
    await Promise.all([seeded, sent]);
    await publish('a', 12);
    expect(tapped).toEqual([
      [name, 3, 10],
      [name, 4, 11],
      [name, 5, 12],
    ]);
  });
});

describe('seeding: exactly once, rejects and progress', () => {
  it('resumes after the saved progress, without appending again what a cut-short seed already wrote', async () => {
    const { broker, engine } = setup(10);
    // A first run mapped v1 0..6, but saved progress only up to v1 offset 4 (v2 head 5).
    for (let i = 0; i < 7; i++)
      engine.append(v2.name, { value: { sku: `s${i}`, qty: 1 }, ts: 100 + i, producer: 'old' });
    engine.commit(v2.name, SEED_FROM, 4);
    engine.commit(v2.name, SEED_HEAD, 5);
    await broker.seed();
    expect(engine.read(v2.name, 0, 100).map((r) => r.value)).toEqual(
      Array.from({ length: 10 }, (_, i) => ({ sku: `s${i}`, qty: 1 })),
    );
    expect(engine.committed(v2.name, SEED_DONE)).toBe(10);
  });

  it('skips and reports what map throws on, returns a promise for, or v2 rejects; v2 still opens', async () => {
    const picky = topic('picky.v2', {
      schema: z.object({ sku: z.string().startsWith('s') }),
      retention: { kind: 'last-n', n: 100 },
      seed: {
        from: v1,
        map: (v: { sku: string }, r) => {
          if (r.offset === 1) throw new Error('boom');
          // A promise that also looks like the value: still `seed_async`.
          if (r.offset === 2) return Object.assign(Promise.resolve(v), { sku: v.sku });
          return r.offset === 3 ? { sku: 'x' } : v;
        },
      },
    });
    const { broker, engine, events } = setup(5, [v1, picky]);
    await broker.seed();
    expect(events).toEqual([
      expect.objectContaining({
        kind: 'rejected',
        topic: 'picky.v2',
        from: v1.name,
        offset: 1,
        code: 'invalid',
      }),
      expect.objectContaining({ kind: 'rejected', offset: 2, code: 'seed_async' }),
      expect.objectContaining({ kind: 'rejected', offset: 3, code: 'invalid' }),
      { kind: 'seeded', topic: 'picky.v2', copied: 2, rejected: 3 },
    ]);
    expect(engine.read('picky.v2', 0, 10).map((r) => r.value)).toEqual([
      { sku: 's0' },
      { sku: 's4' },
    ]);
    // The rejected records stay in v1.
    expect(engine.head(v1.name)).toBe(5);
    const a = connect(broker, 'A', all);
    expect(await a.call('publish', { topic: 'picky.v2', value: { sku: 'sNew' } })).toEqual({
      ok: true,
      value: { offset: 2 },
    });
  });

  it('reports at most 10 rejects a second, and counts them all in bus:seeded', async () => {
    const strict = topic('strict.v2', {
      schema: z.never(),
      retention: { kind: 'last-n', n: 100 },
      seed: { from: v1, map: (v: unknown) => v },
    });
    const { broker, events } = setup(30, [v1, strict]);
    await broker.seed();
    expect(events.filter((e) => e.kind === 'rejected')).toHaveLength(10);
    expect(events.at(-1)).toEqual({ kind: 'seeded', topic: 'strict.v2', copied: 0, rejected: 30 });
  });

  it('a seed that ended doesn’t run again, even with new v1 records', async () => {
    const { broker, engine } = setup(2);
    await broker.seed();
    engine.append(v1.name, { value: { sku: 'late' }, ts: 1, producer: 'p' });
    await broker.seed();
    expect(engine.head(v2.name)).toBe(2);
  });
});

describe('follow, unlisted sources and dropTopic', () => {
  const following = topic('cart.items.v2', {
    schema: z.object({ sku: z.string(), qty: z.number() }),
    retention: { kind: 'last-n', n: 100 },
    seed: { from: v1, follow: true, map: (v: { sku: string }) => ({ sku: v.sku, qty: 1 }) },
  });

  it('with follow, a v1 publish after the seed reaches v2, keeping its ts and producer', async () => {
    const { broker, engine, events } = setup(2, [v1, following]);
    await broker.seed();
    const a = connect(broker, 'A', all);
    await a.call('publish', { topic: v1.name, value: { sku: 'late' } });
    await a.call('publish', { topic: v1.name, value: { sku: 7 } }); // v2 rejects it
    await flush();
    expect(engine.read(following.name, 0, 10).map((r) => [r.value, r.producer, r.ts])).toEqual([
      [{ sku: 's0', qty: 1 }, 'old', 100],
      [{ sku: 's1', qty: 1 }, 'old', 101],
      [{ sku: 'late', qty: 1 }, 'A', 5],
    ]);
    expect(events.at(-1)).toMatchObject({ kind: 'rejected', topic: following.name, offset: 3 });
  });

  it('without a seed to run (memory topics), follow forwards from the start', async () => {
    const { broker, engine } = setup(0, [v1, following]);
    const a = connect(broker, 'A', all);
    await a.call('publish', { topic: v1.name, value: { sku: 'x' } });
    await flush();
    expect(engine.read(following.name, 0, 10).map((r) => r.value)).toEqual([{ sku: 'x', qty: 1 }]);
  });

  it('seeds from a source the contracts no longer list; isolates can’t reach it', async () => {
    const engine = new TsEngine();
    const broker = new Broker({ contracts: contracts(v2), engine });
    engine.append(v1.name, { value: { sku: 'old' }, ts: 1, producer: 'p' });
    await broker.seed();
    expect(engine.read(v2.name, 0, 10).map((r) => r.value)).toEqual([{ sku: 'old', qty: 1 }]);
    const a = connect(broker, 'A', all);
    expect(await a.call('publish', { topic: v1.name, value: { sku: 'x' } })).toMatchObject({
      ok: false,
      error: { code: 'unknown_topic' },
    });
    expect(broker.seedSources).toEqual([v1.name]);
  });

  it('dropTopic refuses a listed topic, one a pending seed reads, and rejected records unless forced', () => {
    const engine = new TsEngine();
    const broker = new Broker({ contracts: contracts(v2), engine });
    expect(broker.dropRefusal(v2.name, false)).toMatchObject({ error: { code: 'invalid' } });
    engine.commit(v2.name, SEED_FROM, 3);
    expect(broker.dropRefusal(v1.name, false)).toMatchObject({ error: { code: 'seed_pending' } });
    engine.commit(v2.name, SEED_DONE, 10);
    expect(broker.dropRefusal(v1.name, false)).toBeUndefined();
    engine.commit(v2.name, SEED_REJECTED, 2);
    expect(broker.dropRefusal(v1.name, false)).toMatchObject({ error: { code: 'invalid' } });
    expect(broker.dropRefusal(v1.name, true)).toBeUndefined();
  });
});

describe('seed in the contracts', () => {
  it('goes into the boot config as the source name and follow flag', () => {
    expect(topicConfig(v2).seed).toEqual({ from: v1.name, follow: false });
  });

  it('takes a source the contracts don’t list, and rejects cycles', () => {
    expect(() => contracts(v2)).not.toThrow();
    let first: AnyTopicDef | undefined;
    const second = topic('b.v1', {
      schema: unchecked(),
      retention: { kind: 'last-n', n: 1 },
      seed: {
        get from(): AnyTopicDef {
          if (!first) throw new Error('not built yet');
          return first;
        },
        map: (x: unknown) => x,
      },
    });
    first = topic('a.v1', {
      schema: unchecked(),
      retention: { kind: 'last-n', n: 1 },
      seed: { from: second, map: (x: unknown) => x },
    });
    const both = [first, second];
    expect(() => contracts(...both)).toThrow(/cycle/);
  });
});
