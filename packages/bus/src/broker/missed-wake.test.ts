// A suspended isolate is woken at once for a record it was still to finish
// when its connection ended (ADR 0001, #812): `detach` with `wake`.
import type { Grants } from '@isoloop/protocol';
import { describe, expect, it } from 'vitest';
import { connect, fakeIsolate, flush, type FakeIsolate } from '../../test/memory-port';
import { contracts, topic, unchecked } from '../contracts/topic';
import { TsEngine } from '../engine/ts-engine';
import { Broker, type BrokerOptions } from './broker';

const notes = topic('notes.v1', {
  schema: unchecked<string>(),
  retention: { kind: 'last-n', n: 100 },
});
/** The same topic, with a log of 2 records. */
const short = topic('notes.v1', {
  schema: unchecked<string>(),
  retention: { kind: 'last-n', n: 2 },
});
const all: Grants = { publish: ['*'], subscribe: ['*'] };
const T = 'notes.v1';

function setup(opts: Partial<BrokerOptions> = {}) {
  const woken: [string, string][] = [];
  const broker = new Broker({
    contracts: contracts(notes),
    engine: new TsEngine(),
    onWake: (id, t) => woken.push([id, t]),
    ...opts,
  });
  /** Somebody else publishes, and what that delivers goes out. */
  const pub = async (value: string, key?: string) => {
    await broker.publish({ kind: 'host' }, T, key, value);
    await flush();
  };
  const subscriber = async (
    id: string,
    p: { from?: string; group?: string } = {},
    pool?: string,
  ) => {
    const iso = fakeIsolate(id);
    broker.attach(id, all, iso.port, pool === undefined ? {} : { pool, token: id });
    await iso.call('subscribe', { topic: T, from: 'committed', ...p });
    return iso;
  };
  const watcher = async (id: string, keys?: string[]) => {
    const iso = connect(broker, id, all);
    await iso.call('watch', { topic: T, ...(keys ? { keys } : {}) });
    await seen(iso, 1);
    return iso;
  };
  const suspend = (id: string) => broker.detach(id, true, { wake: true, suspended: true });
  return { broker, woken, pub, subscriber, watcher, suspend };
}

const commit = (iso: FakeIsolate, offset: number) =>
  iso.call('commits', { offsets: [{ topic: T, offset, seq: iso.seq(T) }] });
const seen = (iso: FakeIsolate, vseq: number) =>
  iso.call('commits', { offsets: [], seen: [{ topic: T, vseq }] });

const WOKEN = [['H', T]];

describe('a subscription with a record left when its isolate is suspended', () => {
  it('delivered and not committed: wakes it once, not again for the next record', async () => {
    const { woken, pub, subscriber, suspend } = setup();
    await subscriber('H');
    await pub('a');
    suspend('H');
    expect(woken).toEqual(WOKEN);
    await pub('b');
    expect(woken).toEqual(WOKEN);
  });

  it('committed: sleeps, and the next record wakes it once', async () => {
    const { woken, pub, subscriber, suspend } = setup();
    const h = await subscriber('H');
    await pub('a');
    expect(await commit(h, 0)).toMatchObject({ ok: true });
    suspend('H');
    expect(woken).toEqual([]);
    await pub('b');
    await pub('c');
    expect(woken).toEqual(WOKEN);
  });

  it('held back at 0 credit: wakes it', async () => {
    const { woken, pub, subscriber, suspend } = setup({ inboxLimit: 1 });
    const h = await subscriber('H');
    await pub('a');
    await pub('b');
    expect(h.values(T)).toEqual(['a']);
    h.send({ v: 1, t: 'commits', p: { offsets: [{ topic: T, offset: 0, seq: h.seq(T) }] } });
    suspend('H'); // before the microtask that delivers `b`
    expect(woken).toEqual(WOKEN);
  });

  it('held back by a busy pacing window: wakes it', async () => {
    const { woken, pub, subscriber, suspend } = setup({
      delivery: {},
      timers: { set: () => {} }, // the window never ends
    });
    const h = await subscriber('H');
    await pub('a');
    await commit(h, 0);
    await pub('b');
    expect(h.values(T)).toEqual(['a']);
    suspend('H');
    expect(woken).toEqual(WOKEN);
  });

  it('its own record: sleeps, unless somebody else published after it', async () => {
    const { woken, pub, subscriber, suspend } = setup();
    const h = await subscriber('H');
    await h.call('publish', { topic: T, value: 'mine' });
    expect(h.values(T)).toEqual(['mine']);
    suspend('H');
    expect(woken).toEqual([]);
    const again = await subscriber('H');
    await again.call('publish', { topic: T, value: 'mine' });
    await pub('a');
    suspend('H');
    expect(woken).toEqual(WOKEN);
  });

  it.each([
    ['its own pool', 'p', []],
    ['another pool', 'q', WOKEN],
  ])('a record from a member of %s', async (_, pool, expected) => {
    const { woken, subscriber, suspend } = setup();
    const h = await subscriber('H', {}, 'p');
    const other = await subscriber('M', {}, pool);
    await other.call('publish', { topic: T, value: 'state' });
    expect(h.values(T)).toEqual(['state']);
    suspend('H');
    expect(woken).toEqual(expected);
  });

  it("somebody else's record committed, its own after it not: sleeps", async () => {
    const { woken, pub, subscriber, suspend } = setup();
    const h = await subscriber('H');
    await pub('a');
    await h.call('publish', { topic: T, value: 'mine' });
    await commit(h, 0);
    suspend('H');
    expect(woken).toEqual([]);
  });

  it('a record it never finishes wakes it once, not after every start', async () => {
    const { woken, pub, subscriber, suspend } = setup();
    await subscriber('H');
    await pub('a');
    suspend('H');
    expect(woken).toEqual(WOKEN);
    const again = await subscriber('H');
    expect(again.values(T)).toEqual(['a']); // again, and again not committed
    suspend('H');
    expect(woken).toHaveLength(1);
    await pub('b');
    expect(woken).toHaveLength(2);
    await subscriber('H');
    suspend('H');
    expect(woken).toHaveLength(2);
  });

  it("history replayed from 'earliest' and never committed: sleeps", async () => {
    const { woken, pub, subscriber, suspend } = setup();
    await pub('a');
    await pub('b');
    const h = await subscriber('H', { from: 'earliest' });
    expect(h.values(T)).toEqual(['a', 'b']);
    suspend('H');
    expect(woken).toEqual([]);
  });

  it('subscribed again meanwhile: still wakes it, unless it finished the record first', async () => {
    const { woken, pub, subscriber, suspend } = setup();
    const h = await subscriber('H');
    await pub('a');
    await commit(h, 0);
    await h.call('subscribe', { topic: T, from: 'earliest' }); // gets `a` again
    suspend('H');
    expect(woken).toEqual([]);
    const h2 = await subscriber('H');
    await pub('b');
    await h2.call('subscribe', { topic: T, from: 'committed' });
    suspend('H');
    expect(woken).toEqual(WOKEN);
  });
});

/** `A` publishes, then goes, while its record is still being validated: who's woken when `B`, of `pool`, goes too. */
async function late(pool: string, follow: boolean): Promise<string[]> {
  const valid: (() => void)[] = [];
  const validate = (value: unknown) =>
    new Promise<{ value: string }>((r) => valid.push(() => r({ value: String(value) })));
  const slow = topic('slow.v1', {
    schema: { '~standard': { version: 1, vendor: 'test', validate } },
    retention: { kind: 'last-n', n: 100 },
  });
  const follower = topic('follower.v1', {
    schema: unchecked<string>(),
    retention: { kind: 'last-n', n: 100 },
    seed: { from: slow, map: String, follow: true },
  });
  const { broker, woken, suspend } = setup({ contracts: contracts(slow, follower) });
  const [a, b] = [fakeIsolate('A'), fakeIsolate('B')];
  broker.attach('A', all, a.port, { pool: 'p', token: 'A' });
  broker.attach('B', all, b.port, { pool, token: 'B' });
  const read = follow ? 'follower.v1' : 'slow.v1';
  await b.call('subscribe', { topic: read, from: 'committed' });
  a.send({ v: 1, t: 'publish', id: 'x', p: { topic: 'slow.v1', value: 'state' } });
  suspend('A');
  for (const done of valid) done();
  await flush();
  expect(b.values(read)).toEqual(['state']);
  suspend('B');
  return woken.map(([id]) => id);
}

describe('a record that lands after its producer is gone', () => {
  it.each([
    ['on the topic itself', false],
    ['on a topic that follows it', true],
  ])('%s: counts as from the pool it was published in', async (_, follow) => {
    expect(await late('p', follow)).toEqual([]);
    expect(await late('q', follow)).toEqual(['B']);
  });
});

describe('a group', () => {
  it('its last member sleeps with only records of its own or its pool unfinished', async () => {
    const { woken, pub, subscriber, suspend } = setup();
    await subscriber('X', { group: 'g' });
    const h = await subscriber('H', { group: 'g' }, 'p');
    const m = await subscriber('M', {}, 'p');
    await pub('a'); // to H, and every second one after it
    await h.call('publish', { topic: T, value: 'mine' }); // to X, then to H
    await pub('b');
    await m.call('publish', { topic: T, value: 'from its pool' }); // to X, then to H
    await commit(h, 2);
    suspend('X');
    await flush();
    expect(h.values(T)).toEqual(['a', 'b', 'mine', 'from its pool']);
    suspend('H');
    expect(woken).toEqual([]);
  });

  it('its last member is woken for an earlier record, with a later one committed', async () => {
    const { woken, pub, subscriber, suspend } = setup();
    await subscriber('H', { group: 'g' });
    const x = await subscriber('X', { group: 'g' });
    await pub('a'); // to H
    await pub('b'); // to X
    await commit(x, 1);
    suspend('H');
    await flush();
    expect(woken).toEqual([]);
    suspend('X'); // has `a` now
    expect(woken).toEqual([['X', T]]);
  });

  it('a member that subscribed again meanwhile is woken for what the others leave it', async () => {
    const { woken, pub, subscriber, suspend } = setup();
    const x = await subscriber('X', { group: 'g' });
    const h = await subscriber('H', { group: 'g' });
    await pub('a'); // to H
    await pub('b'); // to X
    await commit(h, 0);
    expect(x.values(T)).toEqual(['b']);
    await h.call('subscribe', { topic: T, group: 'g', from: 'committed' });
    suspend('X');
    await flush();
    expect(h.values(T)).toEqual(['a', 'b']);
    suspend('H');
    expect(woken).toEqual([['H', T]]);
  });

  it('its last member is woken for a record still held back at 0 credit', async () => {
    const { woken, pub, subscriber, suspend } = setup({ inboxLimit: 1 });
    const h = await subscriber('H', { group: 'g' });
    await pub('a');
    await pub('b');
    expect(h.values(T)).toEqual(['a']);
    void commit(h, 0); // `b` goes out in the next microtask
    suspend('H');
    expect(woken).toEqual([['H', T]]);
  });

  it('its last member sleeps when retention removed the records it had left', async () => {
    const { woken, pub, subscriber, suspend } = setup({ contracts: contracts(short) });
    const h = await subscriber('H', { group: 'g' });
    await pub('a');
    const mine = () => h.call('publish', { topic: T, value: 'mine' });
    await Promise.all([mine(), mine()]);
    await flush();
    expect(h.values(T)).toEqual(['a', 'mine', 'mine']);
    suspend('H');
    expect(woken).toEqual([]);
  });

  it('its last member sleeps with only a record from before it joined unfinished', async () => {
    const { woken, pub, subscriber, suspend } = setup();
    await pub('old');
    const h = await subscriber('H', { group: 'g', from: 'earliest' });
    const x = await subscriber('X', { group: 'g' });
    await pub('a');
    expect([h.values(T), x.values(T)]).toEqual([['old'], ['a']]);
    await commit(x, 1);
    suspend('X');
    await flush();
    suspend('H');
    expect(woken).toEqual([]);
  });

  it('only its last member is woken: the others take what a member leaves', async () => {
    const { broker, woken, pub, subscriber, suspend } = setup();
    await subscriber('X', { group: 'g' });
    const h = await subscriber('H', { group: 'g' });
    await pub('a');
    await pub('b');
    suspend('X');
    await flush();
    expect(woken).toEqual([]);
    expect(new Set(h.values(T))).toEqual(new Set(['a', 'b']));
    suspend('H');
    expect(woken).toEqual(WOKEN);
    expect(broker.dropped).toBe(0);
  });

  it('its last member is woken for records still waiting to be delivered again', async () => {
    const { woken, pub, subscriber, suspend } = setup();
    await subscriber('X', { group: 'g' });
    await subscriber('H', { group: 'g' });
    await pub('a');
    await pub('b');
    suspend('X');
    suspend('H'); // before the microtask that delivers what `X` left
    expect(woken).toEqual(WOKEN);
  });

  it('with everything committed, its last member sleeps', async () => {
    const { woken, pub, subscriber, suspend } = setup();
    const h = await subscriber('H', { group: 'g' });
    await pub('a');
    await commit(h, 0);
    suspend('H');
    expect(woken).toEqual([]);
  });
});

describe('a detach that is not for a sleeping headless isolate', () => {
  it.each([
    ['stopped', (b: Broker): void => b.detach('H', false)],
    ['restarted', (b: Broker): void => b.detach('H', true)],
    ['visual', (b: Broker): void => b.detach('H', true, { wake: false, suspended: true })],
    ['attached again', (b: Broker): void => void connect(b, 'H', all)],
  ] as const)('%s: wakes nobody', async (_, end) => {
    const { broker, woken, pub, subscriber } = setup();
    const h = await subscriber('H');
    await h.call('watch', { topic: T });
    await pub('a');
    end(broker);
    expect(woken).toEqual([]);
  });
});

describe('a watch', () => {
  it('a view its isolate has not settled wakes it, a settled one does not', async () => {
    const { woken, pub, watcher, suspend } = setup();
    const h = await watcher('H');
    await pub('a', 'k');
    await seen(h, 2);
    suspend('H');
    expect(woken).toEqual([]);
    await watcher('H');
    await pub('b', 'k');
    suspend('H');
    expect(woken).toEqual(WOKEN);
  });

  it('a record behind the view in flight wakes it, even when that view is settled last', async () => {
    const { woken, pub, watcher, suspend } = setup();
    const h = await watcher('H');
    await pub('a', 'k');
    await pub('b', 'k'); // waits for `a`'s view
    h.send({ v: 1, t: 'commits', p: { offsets: [], seen: [{ topic: T, vseq: 2 }] } });
    suspend('H'); // before `b`'s view goes out
    expect(woken).toEqual(WOKEN);
  });

  it('watched again meanwhile: still wakes it, until the new view is settled', async () => {
    const { woken, pub, watcher, suspend } = setup();
    const again = async () => {
      const h = await watcher('H');
      await pub('a', 'k');
      await h.call('watch', { topic: T, have: [['k', 0]] });
      return h;
    };
    await again();
    suspend('H');
    expect(woken).toEqual(WOKEN);
    const h = await again();
    await seen(h, 1);
    await h.call('watch', { topic: T, have: [['k', 0]] }); // its first view isn't settled
    suspend('H');
    expect(woken).toEqual(WOKEN);
  });

  it('with keys, only a record with one of them wakes it', async () => {
    const { woken, pub, watcher, suspend } = setup();
    await watcher('H', ['k']);
    await pub('a', 'other');
    await pub('b');
    suspend('H');
    expect(woken).toEqual([]);
    await watcher('H', ['k']);
    await pub('c', 'k');
    await pub('d', 'other');
    suspend('H');
    expect(woken).toEqual(WOKEN);
  });

  it('its own record does not wake it', async () => {
    const { woken, watcher, suspend } = setup();
    const h = await watcher('H');
    await h.call('publish', { topic: T, key: 'k', value: 'mine' });
    suspend('H');
    expect(woken).toEqual([]);
  });
});
