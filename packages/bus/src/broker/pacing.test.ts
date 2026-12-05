// Adaptive delivery (ADR 0028, decision 2): an idle subscription gets a record
// at once; a busy one waits for the window's end or for `max` records.
/* oxlint-disable no-await-in-loop -- publishes must land in order, one task each */
import type { DeliveryConfig, Grants } from '@isoloop/protocol';
import { describe, expect, it } from 'vitest';
import { connect } from '../../test/memory-port';
import { Broker } from './broker';
import { TsEngine } from '../engine/ts-engine';
import { contracts, topic, unchecked } from '../contracts/topic';

const notes = topic('notes.v1', {
  schema: unchecked<string>(),
  retention: { kind: 'last-n', n: 1000 },
});
const all: Grants = { publish: ['*'], subscribe: ['*'] };

const micro = () => new Promise<void>((r) => queueMicrotask(r)).then(() => {});
const settle = async () => {
  for (let i = 0; i < 5; i++) await micro();
};

/** A broker whose windows end only when the test calls `end()`. */
function setup(delivery: DeliveryConfig = {}, inboxLimit?: number) {
  let timers: { fn: () => void; ms: number }[] = [];
  const broker = new Broker({
    contracts: contracts(notes),
    engine: new TsEngine(),
    delivery,
    timers: { set: (fn, ms) => void timers.push({ fn, ms }) },
    ...(inboxLimit ? { inboxLimit } : {}),
  });
  /** Ends every running window. */
  const end = async () => {
    const run = timers;
    timers = [];
    for (const t of run) t.fn();
    await settle();
  };
  return { broker, end, windows: () => timers.map((t) => t.ms) };
}

const delivers = (inbox: { t: string }[]) => inbox.filter((m) => m.t === 'deliver').length;

async function publish(p: ReturnType<typeof connect>, value: string, key?: string) {
  p.send({
    v: 1,
    t: 'publish',
    id: value,
    p: key === undefined ? { topic: 'notes.v1', value } : { topic: 'notes.v1', key, value },
  });
  await settle();
}

async function subscriber(broker: Broker, id: string, group?: string) {
  const s = connect(broker, id, all);
  s.send({
    v: 1,
    t: 'subscribe',
    p: group ? { topic: 'notes.v1', from: 'latest', group } : { topic: 'notes.v1', from: 'latest' },
  });
  await settle();
  return s;
}

describe('adaptive delivery', () => {
  it('sends a record to an idle subscription at once, and holds the next ones for the window', async () => {
    const { broker, end, windows } = setup();
    const p = connect(broker, 'P', all);
    const s = await subscriber(broker, 'S');

    await publish(p, 'a');
    expect(s.values('notes.v1')).toEqual(['a']);
    expect(windows()).toEqual([1]);
    await publish(p, 'b');
    await publish(p, 'c');
    expect(s.values('notes.v1')).toEqual(['a']);
    await end();
    expect(s.values('notes.v1')).toEqual(['a', 'b', 'c']);
    expect(delivers(s.inbox)).toBe(2);
    // The window after b and c ends with nothing new: idle again.
    await end();
    expect(windows()).toEqual([]);
    await publish(p, 'd');
    expect(s.values('notes.v1')).toEqual(['a', 'b', 'c', 'd']);
  });

  it('uses the configured window', async () => {
    const { broker, windows } = setup({ windowMs: 7 });
    const p = connect(broker, 'P', all);
    await subscriber(broker, 'S');
    await publish(p, 'a');
    expect(windows()).toEqual([7]);
  });

  it('sends at once when max records are ready, without waiting for the window', async () => {
    const { broker, end } = setup({ max: 3 });
    const p = connect(broker, 'P', all);
    const s = await subscriber(broker, 'S');
    await publish(p, 'a');
    await publish(p, 'b');
    await publish(p, 'c');
    expect(s.values('notes.v1')).toEqual(['a']);
    await publish(p, 'd');
    expect(s.values('notes.v1')).toEqual(['a', 'b', 'c', 'd']);
    expect(delivers(s.inbox)).toBe(2);
    await end();
  });

  it('sends every record at once with a 0 ms window, and sets no timer', async () => {
    const { broker, windows } = setup({ windowMs: 0 });
    const p = connect(broker, 'P', all);
    const s = await subscriber(broker, 'S');
    for (const v of ['a', 'b', 'c']) await publish(p, v);
    expect(s.values('notes.v1')).toEqual(['a', 'b', 'c']);
    expect(delivers(s.inbox)).toBe(3);
    expect(windows()).toEqual([]);
  });

  it('keeps one window per subscription: a busy one doesn’t hold an idle one', async () => {
    const { broker, end } = setup();
    const p = connect(broker, 'P', all);
    const busy = await subscriber(broker, 'B');
    await publish(p, 'a');
    const late = await subscriber(broker, 'L');
    await publish(p, 'b');
    expect(busy.values('notes.v1')).toEqual(['a']);
    expect(late.values('notes.v1')).toEqual(['b']);
    await end();
    expect(busy.values('notes.v1')).toEqual(['a', 'b']);
  });

  it('never delivers to a subscription dropped while its window runs', async () => {
    const { broker, end, windows } = setup();
    const p = connect(broker, 'P', all);
    const s = await subscriber(broker, 'S');
    await publish(p, 'a');
    await publish(p, 'b');
    s.send({ v: 1, t: 'unsubscribe', p: { topic: 'notes.v1' } });
    await settle();
    await end();
    expect(s.values('notes.v1')).toEqual(['a']);
    expect(windows()).toEqual([]);
  });

  it('never delivers to a disconnected isolate when its window ends', async () => {
    const { broker, end } = setup();
    const p = connect(broker, 'P', all);
    const s = await subscriber(broker, 'S');
    await publish(p, 'a');
    await publish(p, 'b');
    broker.detach('S', true);
    await end();
    expect(s.values('notes.v1')).toEqual(['a']);
  });

  it('pauses at 0 credit and resumes on commit', async () => {
    const { broker, end } = setup({}, 2);
    const p = connect(broker, 'P', all);
    const s = await subscriber(broker, 'S');
    for (const v of ['a', 'b', 'c']) await publish(p, v);
    await end();
    await end();
    expect(s.values('notes.v1')).toEqual(['a', 'b']);
    await s.call('commits', {
      offsets: [{ topic: 'notes.v1', offset: 1, seq: s.seq('notes.v1') }],
    });
    await settle();
    // Idle by then: the window after a and b ended with nothing to send.
    expect(s.values('notes.v1')).toEqual(['a', 'b', 'c']);
  });

  it('keeps per-key order in a group across windows, with one window for the group', async () => {
    const { broker, end } = setup();
    const p = connect(broker, 'P', all);
    const a = await subscriber(broker, 'A', 'g');
    const b = await subscriber(broker, 'B', 'g');
    for (let i = 0; i < 30; i++) {
      await publish(p, `${i % 3}:${i}`, `k${i % 3}`);
      if (i % 4 === 0) await end();
    }
    await end();
    await end();
    const got = [...a.values('notes.v1'), ...b.values('notes.v1')];
    expect(got).toHaveLength(30);
    for (const s of [a, b]) {
      const byKey = new Map<string, number[]>();
      for (const v of s.values('notes.v1').map(String)) {
        const [k = '', n = ''] = v.split(':');
        byKey.set(k, [...(byKey.get(k) ?? []), Number(n)]);
      }
      for (const ns of byKey.values())
        expect(ns.every((n, i) => i === 0 || (ns[i - 1] ?? -1) < n)).toBe(true);
    }
    // Fewer deliveries than records: the group's window gathered them.
    expect(delivers(a.inbox) + delivers(b.inbox)).toBeLessThan(30);
  });
});

const sub = (broker: Broker, consumer: string) => {
  const row = broker.stats().subscriptions.find((x) => x.consumer === consumer);
  return row && { deliveries: row.deliveries, delivered: row.delivered };
};

describe('delivery counter', () => {
  it('counts deliveries and the records in them per subscription', async () => {
    const { broker, end } = setup();
    const p = connect(broker, 'P', all);
    await subscriber(broker, 'S');
    await publish(p, 'a');
    await publish(p, 'b');
    await publish(p, 'c');
    expect(sub(broker, 'S')).toEqual({ deliveries: 1, delivered: 1 });
    await end();
    expect(sub(broker, 'S')).toEqual({ deliveries: 2, delivered: 3 });
  });

  it('counts a consumer group once, across its members', async () => {
    const { broker } = setup({ windowMs: 0 });
    const p = connect(broker, 'P', all);
    await subscriber(broker, 'S1', 'g');
    await subscriber(broker, 'S2', 'g');
    await publish(p, 'a');
    await publish(p, 'b');
    expect(broker.stats().subscriptions).toHaveLength(1);
    expect(sub(broker, 'group:g')).toEqual({ deliveries: 2, delivered: 2 });
  });

  it('counts messages by type on each port', async () => {
    const { broker } = setup({ windowMs: 0 });
    const p = connect(broker, 'P', all);
    const s = await subscriber(broker, 'S');
    await publish(p, 'a');
    p.send({
      v: 1,
      t: 'publishes',
      p: { records: [{ id: 'x', topic: 'notes.v1', value: 'b' }] },
    });
    await settle();
    const ports = new Map(broker.stats().ports.map((x) => [x.isolate, x.messages]));
    expect(ports.get('P')).toMatchObject({ publish: 1, publishes: 1, result: 1, results: 1 });
    expect(ports.get('S')).toMatchObject({ deliver: 2 });
    expect(s.values('notes.v1')).toEqual(['a', 'b']);
  });
});
