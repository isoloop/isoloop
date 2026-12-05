// M5b spike, prototype B: the broker coalesces `deliver`s across tasks.
/* oxlint-disable no-await-in-loop -- publishes must land in order, one task each */
import type { Grants } from '@isoloop/protocol';
import { describe, expect, it } from 'vitest';
import { connect } from '../../test/memory-port';
import { Broker, type CoalesceOptions } from './broker';
import { TsEngine } from '../engine/ts-engine';
import { contracts, topic, unchecked } from '../contracts/topic';

const notes = topic('notes.v1', {
  schema: unchecked<string>(),
  retention: { kind: 'last-n', n: 1000 },
});
const all: Grants = { publish: ['*'], subscribe: ['*'] };

/** Microtasks only: a window ends only when the test says so. */
const micro = () => new Promise<void>((r) => queueMicrotask(r)).then(() => {});
const settle = async () => {
  for (let i = 0; i < 5; i++) await micro();
};

function setup(coalesce: CoalesceOptions, batchSize?: number) {
  let ticks: (() => void)[] = [];
  const broker = new Broker({
    contracts: contracts(notes),
    engine: new TsEngine(),
    coalesce,
    tick: (fn) => ticks.push(fn),
    timers: { set: (fn) => ticks.push(fn) },
    ...(batchSize ? { batchSize } : {}),
  });
  const tick = async () => {
    const run = ticks;
    ticks = [];
    for (const f of run) f();
    await settle();
  };
  return { broker, tick, pending: () => ticks.length };
}

const delivers = (inbox: { t: string }[]) => inbox.filter((m) => m.t === 'deliver').length;

async function publish(p: ReturnType<typeof connect>, value: string) {
  p.send({ v: 1, t: 'publish', id: value, p: { topic: 'notes.v1', value } });
  await settle();
}

describe('prototype B, adaptive', () => {
  it('sends a lone record at once, then holds the next ones for the window', async () => {
    const { broker, tick } = setup({ mode: 'adaptive', window: 'tick' });
    const p = connect(broker, 'P', all);
    const s = connect(broker, 'S', all);
    s.send({ v: 1, t: 'subscribe', p: { topic: 'notes.v1', from: 'latest' } });
    await settle();
    await tick(); // nothing in flight: cool

    await publish(p, 'a');
    expect(s.values('notes.v1')).toEqual(['a']); // no wait
    await publish(p, 'b');
    await publish(p, 'c');
    expect(s.values('notes.v1')).toEqual(['a']); // held: a deliver went out this window
    await tick();
    expect(s.values('notes.v1')).toEqual(['a', 'b', 'c']);
    expect(delivers(s.inbox)).toBe(2);
    await tick(); // the window after b, c ends with nothing new: cool again
    await publish(p, 'd');
    expect(s.values('notes.v1')).toEqual(['a', 'b', 'c', 'd']);
  });

  it('sends at once when max records are ready', async () => {
    const { broker, tick } = setup({ mode: 'adaptive', window: 'tick', max: 3 });
    const p = connect(broker, 'P', all);
    const s = connect(broker, 'S', all);
    s.send({ v: 1, t: 'subscribe', p: { topic: 'notes.v1', from: 'latest' } });
    await settle();
    await tick();
    await publish(p, 'a');
    for (const v of ['b', 'c']) await publish(p, v);
    expect(s.values('notes.v1')).toEqual(['a']);
    await publish(p, 'd'); // 3 ready
    expect(s.values('notes.v1')).toEqual(['a', 'b', 'c', 'd']);
    await tick();
  });

  it('never delivers to a subscription dropped while its window runs', async () => {
    const { broker, tick, pending } = setup({ mode: 'adaptive', window: 'tick' });
    const p = connect(broker, 'P', all);
    const s = connect(broker, 'S', all);
    s.send({ v: 1, t: 'subscribe', p: { topic: 'notes.v1', from: 'latest' } });
    await settle();
    await tick();
    await publish(p, 'a');
    await publish(p, 'b');
    expect(pending()).toBe(1);
    s.send({ v: 1, t: 'unsubscribe', p: { topic: 'notes.v1' } });
    await settle();
    await tick();
    expect(s.values('notes.v1')).toEqual(['a']);
    expect(pending()).toBe(0); // the window ended without re-arming
  });

  it('keeps per-key order in a group across windows', async () => {
    const { broker, tick } = setup({ mode: 'adaptive', window: 'tick' });
    const p = connect(broker, 'P', all);
    const a = connect(broker, 'A', all);
    const b = connect(broker, 'B', all);
    for (const s of [a, b])
      s.send({ v: 1, t: 'subscribe', p: { topic: 'notes.v1', from: 'latest', group: 'g' } });
    await settle();
    await tick();
    for (let i = 0; i < 20; i++) {
      p.send({
        v: 1,
        t: 'publish',
        id: `p${i}`,
        p: { topic: 'notes.v1', key: `k${i % 3}`, value: `${i % 3}:${i}` },
      });
      await settle();
      if (i % 4 === 0) await tick();
    }
    await tick();
    await tick();
    const got = [...a.values('notes.v1'), ...b.values('notes.v1')].map(String);
    expect(got).toHaveLength(20);
    for (const s of [a, b]) {
      const byKey = new Map<string, number[]>();
      for (const v of s.values('notes.v1').map(String)) {
        const [k = '', n = ''] = v.split(':');
        byKey.set(k, [...(byKey.get(k) ?? []), Number(n)]);
      }
      for (const ns of byKey.values())
        expect(ns.every((n, i) => i === 0 || (ns[i - 1] ?? -1) < n)).toBe(true);
    }
  });
});

describe('prototype B, fixed', () => {
  it('holds even a lone record until the window ends', async () => {
    const { broker, tick } = setup({ mode: 'fixed', window: 'tick' });
    const p = connect(broker, 'P', all);
    const s = connect(broker, 'S', all);
    s.send({ v: 1, t: 'subscribe', p: { topic: 'notes.v1', from: 'latest' } });
    await settle();
    await tick();
    await publish(p, 'a');
    await publish(p, 'b');
    expect(s.values('notes.v1')).toEqual([]);
    await tick();
    expect(s.values('notes.v1')).toEqual(['a', 'b']);
    expect(delivers(s.inbox)).toBe(1);
  });

  it('pauses at 0 credit and resumes on commit', async () => {
    const broker = new Broker({
      contracts: contracts(notes),
      engine: new TsEngine(),
      coalesce: { mode: 'fixed', window: 'tick' },
      tick: (fn) => queueMicrotask(fn),
      inboxLimit: 2,
    });
    const p = connect(broker, 'P', all);
    const s = connect(broker, 'S', all);
    s.send({ v: 1, t: 'subscribe', p: { topic: 'notes.v1', from: 'latest' } });
    await settle();
    for (const v of ['a', 'b', 'c']) await publish(p, v);
    await settle();
    expect(s.values('notes.v1')).toEqual(['a', 'b']);
    await s.call('commits', {
      offsets: [{ topic: 'notes.v1', offset: 1, seq: s.seq('notes.v1') }],
    });
    await settle();
    expect(s.values('notes.v1')).toEqual(['a', 'b', 'c']);
  });
});
