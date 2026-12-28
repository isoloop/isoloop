import type { Grants } from '@isoloop/protocol';
import { describe, expect, it } from 'vitest';
import { FakeDisk } from '../../test/fake-disk';
import { connect, fakeIsolate, flush, type FakeIsolate } from '../../test/memory-port';
import { contracts, topic, unchecked } from '../contracts/topic';
import { TsEngine } from '../engine/ts-engine';
import { Broker } from './broker';

// After a bus restart, `resent` tells a subscription that was running on the
// old bus from a new one (ADR 0007, step 3).

const all: Grants = { publish: ['*'], subscribe: ['*'] };
const live = topic('live.v1', {
  schema: unchecked<number>(),
  retention: { kind: 'last-n', n: 100 },
});
const short = topic('short.v1', {
  schema: unchecked<number>(),
  retention: { kind: 'last-n', n: 2 },
});
const saved = topic('saved.v1', {
  schema: unchecked<number>(),
  retention: { kind: 'last-n', n: 100 },
  durability: 'persistent',
});
const kept = topic('kept.v1', {
  schema: unchecked<string>(),
  retention: { kind: 'compacted' },
  durability: 'persistent',
});
const copied = topic('copied.v1', {
  schema: unchecked<number>(),
  retention: { kind: 'last-n', n: 100 },
  seed: { from: saved, map: (v: number) => v },
});

const reattach = (broker: Broker, id: string): FakeIsolate => {
  const iso = fakeIsolate(id);
  broker.attach(id, all, iso.port, { reattach: true });
  return iso;
};
const publish = async (iso: FakeIsolate, name: string, ...values: unknown[]): Promise<void> => {
  // oxlint-disable-next-line no-await-in-loop -- in order
  for (const value of values) await iso.call('publish', { topic: name, value });
};
const kinds = (iso: FakeIsolate): string[] =>
  iso.inbox.filter((m) => m.t === 'reset' || m.t === 'deliver').map((m) => m.t);

/** A new bus that got 1 and 2 before any subscribe. */
const restartedInMemory = async (name = live.name) => {
  const broker = new Broker({ contracts: contracts(live, short), engine: new TsEngine() });
  const p = connect(broker, 'P', all);
  await publish(p, name, 1, 2);
  return { broker, p };
};

const join = async (broker: Broker, id: string, resent: boolean) => {
  const m = reattach(broker, id);
  await m.call('subscribe', { topic: live.name, from: 'latest', group: 'g', resent });
  return m;
};

const boot = async (disk: FakeDisk) => {
  const engine = new TsEngine({ storage: disk });
  const broker = new Broker({ contracts: contracts(live, saved, kept, copied), engine });
  await engine.restore(await disk.open());
  return broker;
};

/** A bus that holds 1 to 4 and two keys; A, or its group, committed the first 3 and 1. */
const restarted = async (group?: string) => {
  const disk = new FakeDisk();
  const before = await boot(disk);
  const a = connect(before, 'A', all);
  const p = connect(before, 'P', all);
  for (const t of [saved, kept])
    // oxlint-disable-next-line no-await-in-loop -- in order
    await a.call('subscribe', { topic: t.name, from: 'earliest', group });
  await publish(p, saved.name, 1, 2, 3);
  await p.call('publish', { topic: kept.name, key: 'x', value: 'a' });
  await a.call('commits', {
    offsets: [
      { topic: saved.name, offset: 2, seq: a.seq(saved.name) },
      { topic: kept.name, offset: 0, seq: a.seq(kept.name) },
    ],
  });
  await publish(p, saved.name, 4);
  await p.call('publish', { topic: kept.name, key: 'y', value: 'b' });
  return boot(disk);
};

describe('a memory topic after a bus restart', () => {
  it.each([
    ['running', { resent: true }, [1, 2, 3]],
    ['new', { resent: false }, [3]],
    ['sent without the field', {}, [3]],
    ['sent with a field that is no boolean', { resent: 'yes' }, [3]],
  ])('from latest, a subscription that is %s', async (_, field, want) => {
    const { broker, p } = await restartedInMemory();
    const a = reattach(broker, 'A');
    await a.call('subscribe', { topic: live.name, from: 'latest', ...field });
    await publish(p, live.name, 3);
    expect(a.values(live.name)).toEqual(want);
    expect(kinds(a)[0]).toBe('reset');
  });

  it.each([true, false])(
    'from earliest, everything on the new log (resent: %s)',
    async (resent) => {
      const { broker } = await restartedInMemory();
      const a = reattach(broker, 'A');
      await a.call('subscribe', { topic: live.name, from: 'earliest', resent });
      expect(a.values(live.name)).toEqual([1, 2]);
    },
  );

  it('a running one starts at the oldest retained record, with no gap', async () => {
    const { broker, p } = await restartedInMemory(short.name);
    await publish(p, short.name, 3);
    const a = reattach(broker, 'A');
    await a.call('subscribe', { topic: short.name, from: 'latest', resent: true });
    expect(a.inbox.flatMap((m) => (m.t === 'deliver' ? [m.p] : []))).toMatchObject([
      { records: [{ value: 2 }, { value: 3 }] },
    ]);
    expect(a.inbox.some((m) => m.t === 'deliver' && m.p.gap)).toBe(false);
  });

  it('on a first connection, `resent` changes nothing', async () => {
    const { broker } = await restartedInMemory();
    const a = connect(broker, 'A', all);
    await a.call('subscribe', { topic: live.name, from: 'latest', resent: true });
    expect(a.values(live.name)).toEqual([]);
    expect(kinds(a)).toEqual([]);
  });

  describe('a group', () => {
    it('that was running starts at the new log; a new member then reads from where it is', async () => {
      const { broker, p } = await restartedInMemory();
      const a = await join(broker, 'A', true);
      expect(a.values(live.name)).toEqual([1, 2]);
      const b = await join(broker, 'B', false);
      await publish(p, live.name, 3, 4);
      expect(new Set([...a.values(live.name), ...b.values(live.name)])).toEqual(
        new Set([1, 2, 3, 4]),
      );
    });

    it('with only a new member starts at its `from`', async () => {
      const { broker, p } = await restartedInMemory();
      const a = await join(broker, 'A', false);
      await publish(p, live.name, 3);
      expect(a.values(live.name)).toEqual([3]);
    });

    it('that has members already: a running one reads from where the group is', async () => {
      const { broker, p } = await restartedInMemory();
      const a = await join(broker, 'A', false);
      const b = await join(broker, 'B', true);
      await publish(p, live.name, 3, 4);
      expect(new Set([...a.values(live.name), ...b.values(live.name)])).toEqual(new Set([3, 4]));
    });
  });
});

describe('a persistent topic after a bus restart', () => {
  it.each([
    ['earliest', { resent: false }, [1, 2, 3, 4, 5]],
    ['latest', { resent: false }, [5]],
    ['committed', { resent: false }, [4, 5]],
    ['earliest', { resent: true }, [4, 5]],
    ['latest', { resent: true }, [4, 5]],
    ['earliest', {}, [4, 5]],
    ['latest', {}, [4, 5]],
  ])('from %s with %o, after a commit under its id', async (from, field, want) => {
    const broker = await restarted();
    const a = reattach(broker, 'A');
    await a.call('subscribe', { topic: saved.name, from, ...field });
    await publish(connect(broker, 'P', all), saved.name, 5);
    expect(a.values(saved.name)).toEqual(want);
    expect(kinds(a)).not.toContain('reset');
  });

  // Known limitation: the bus can't tell whose commit is under the id.
  it.each([
    ['earliest', [4, 5]],
    ['latest', [4, 5]],
  ])(
    'one that hasn’t committed yet resumes after an earlier instance’s commit, from %s',
    async (from, want) => {
      const disk = new FakeDisk();
      const before = await boot(disk);
      const p = connect(before, 'P', all);
      const first = connect(before, 'A', all);
      await first.call('subscribe', { topic: saved.name, from: 'earliest' });
      await publish(p, saved.name, 1, 2, 3, 4);
      const offsets = [{ topic: saved.name, offset: 2, seq: first.seq(saved.name) }];
      await first.call('commits', { offsets });
      await connect(before, 'A', all).call('subscribe', { topic: saved.name, from, resent: false });

      const after = await boot(disk);
      const a = reattach(after, 'A');
      await a.call('subscribe', { topic: saved.name, from, resent: true });
      await publish(connect(after, 'P', all), saved.name, 5);
      expect(a.values(saved.name)).toEqual(want);
    },
  );

  it('a new subscription from earliest gets every key of a compacted topic', async () => {
    const a = reattach(await restarted(), 'A');
    await a.call('subscribe', { topic: kept.name, from: 'earliest', resent: false });
    expect(a.values(kept.name)).toEqual(['a', 'b']);
  });

  it('a running one that never committed starts at its `from`', async () => {
    const broker = await restarted();
    const b = reattach(broker, 'B');
    const c = reattach(broker, 'C');
    await b.call('subscribe', { topic: saved.name, from: 'latest', resent: true });
    await c.call('subscribe', { topic: saved.name, from: 'earliest', resent: true });
    expect([b.values(saved.name), c.values(saved.name)]).toEqual([[], [1, 2, 3, 4]]);
  });

  it.each([{ resent: true }, { resent: false }, {}])(
    'a group goes on after its commit, whatever its member sends: %o',
    async (field) => {
      const broker = await restarted('g');
      const b = reattach(broker, 'B');
      await b.call('subscribe', { topic: saved.name, from: 'earliest', group: 'g', ...field });
      expect(b.values(saved.name)).toEqual([4]);
    },
  );

  it('that runs in memory: a running subscription starts at the new log, a new one at its `from`', async () => {
    const broker = new Broker({ contracts: contracts(saved), engine: new TsEngine() });
    await publish(connect(broker, 'P', all), saved.name, 1, 2);
    const a = reattach(broker, 'A');
    const b = reattach(broker, 'B');
    await a.call('subscribe', { topic: saved.name, from: 'latest', resent: true });
    await b.call('subscribe', { topic: saved.name, from: 'latest', resent: false });
    expect([a.values(saved.name), b.values(saved.name)]).toEqual([[1, 2], []]);
    expect(kinds(a)[0]).toBe('reset');
  });

  // A memory topic seeded from a persistent one copies it again on every bus.
  it.each(['while it seeds', 'after the seed'])(
    'a memory topic seeded from it, subscribed %s: a running `latest` gets no history',
    async (when) => {
      const broker = await restarted();
      const seeded = broker.seed();
      const p = connect(broker, 'P', all);
      if (when === 'after the seed') await seeded;
      const sent = publish(p, copied.name, 10);
      if (when === 'after the seed') await sent;
      const a = reattach(broker, 'A');
      const sub = a.call('subscribe', { topic: copied.name, from: 'latest', resent: true });
      await Promise.all([seeded, sent, sub]);
      await flush();
      expect(a.values(copied.name)).toEqual([10]);
    },
  );
});

const order = async (broker: Broker, p: Record<string, unknown>, meanwhile?: () => unknown) => {
  const a = connect(broker, 'A2', all);
  const answered = a.call('subscribe', p);
  await meanwhile?.();
  await answered;
  return a.inbox.map((m) => m.t);
};

// A subscriber that saw no answer handled nothing, so it may count as new
// (ADR 0007, step 3): the answer goes out before the first record.
describe('the answer to a subscribe comes before its first record', () => {
  it.each([{}, { group: 'g2' }])('at once: %j', async (field) => {
    const broker = await restarted();
    const p = { topic: saved.name, from: 'earliest', ...field };
    expect(await order(broker, p)).toEqual(['result', 'deliver']);
  });
  it.each([{}, { group: 'g2' }])('held by a seed: %j', async (field) => {
    const broker = await restarted();
    const seeded = broker.seed();
    const p = { topic: copied.name, from: 'earliest', ...field };
    expect(await order(broker, p, () => seeded)).toEqual(['result', 'deliver']);
  });
});

const start = async (name: string, p: Record<string, unknown>): Promise<number> => {
  const broker = await restarted('group' in p ? 'g' : undefined);
  await broker.seed();
  await publish(connect(broker, 'P', all), name, 10);
  const r = await reattach(broker, 'A').call('subscribe', { topic: name, ...p });
  return r.ok ? Number(Reflect.get(Object(r.value), 'from')) : Number.NaN;
};

// `latest` and `committed` count as running and `earliest` as new when the
// subscriber can't tell: never a later start than the other choice.
describe('sent with no answer seen, a subscription starts no later than with the other choice', () => {
  const cases = [saved.name, copied.name, live.name].flatMap((name) =>
    (['latest', 'committed', 'earliest'] as const).flatMap((from) => [
      { name, from },
      { name, from, group: 'g' },
    ]),
  );
  it.each(cases)('%j', async ({ name, ...p }) => {
    const resent = p.from !== 'earliest';
    const [chosen, other] = [
      await start(name, { ...p, resent }),
      await start(name, { ...p, resent: !resent }),
    ];
    expect(chosen).toBeLessThanOrEqual(other);
  });
});
