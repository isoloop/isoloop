// Publish batching on the broker (ADR 0028, decision 1): each record of a
// `publishes` goes through the publish pipeline as if sent alone, and the
// answers settled together go back in one `results`.
import type { BusToIsolate, CallResult, Grants } from '@isoloop/protocol';
import { describe, expect, it } from 'vitest';
import { FakeDisk } from '../../test/fake-disk';
import { connect, flush } from '../../test/memory-port';
import { Broker } from './broker';
import { TsEngine } from '../engine/ts-engine';
import { contracts, topic, unchecked } from '../contracts/topic';

const notes = topic('notes.v1', {
  schema: unchecked<string>(),
  retention: { kind: 'last-n', n: 1000 },
});
const strict = topic('strict.v1', {
  schema: {
    '~standard': {
      version: 1,
      vendor: 'test',
      validate: (v: unknown) =>
        typeof v === 'number' ? { value: v } : { issues: [{ message: 'a number', path: [] }] },
    },
  },
  retention: { kind: 'last-n', n: 1000 },
});
const saved = topic('saved.v1', {
  schema: unchecked<string>(),
  retention: { kind: 'last-n', n: 100 },
  durability: 'persistent',
});
const all: Grants = { publish: ['*'], subscribe: ['*'] };

type Results = Extract<BusToIsolate, { t: 'results' }>;
const resultsOf = (inbox: BusToIsolate[]): Results['p']['results'][] =>
  inbox.flatMap((m) => (m.t === 'results' ? [m.p.results] : []));
const answer = (inbox: BusToIsolate[]): Map<string, CallResult> =>
  new Map(
    resultsOf(inbox)
      .flat()
      .map((r) => [r.re, r.p]),
  );

describe('publishes', () => {
  it('appends every record in order and answers them in one results', async () => {
    const broker = new Broker({ contracts: contracts(notes), engine: new TsEngine() });
    const s = connect(broker, 'S', all);
    await s.call('subscribe', { topic: 'notes.v1', from: 'latest' });
    const p = connect(broker, 'P', all);
    p.send({
      v: 1,
      t: 'publishes',
      p: {
        records: [
          { id: 'a', topic: 'notes.v1', value: 'one' },
          { id: 'b', topic: 'notes.v1', key: 'k', value: 'two' },
          { id: 'c', topic: 'notes.v1', value: 'three' },
        ],
      },
    });
    await flush();
    expect(resultsOf(p.inbox)).toHaveLength(1);
    expect([...answer(p.inbox).keys()]).toEqual(['a', 'b', 'c']);
    expect([...answer(p.inbox).values()].every((r) => r.ok)).toBe(true);
    expect(s.values('notes.v1')).toEqual(['one', 'two', 'three']);
    // Appended in one task, so one delivery carries all three.
    expect(s.inbox.filter((m) => m.t === 'deliver')).toHaveLength(1);
  });

  it('fails only the records that are wrong, and appends the rest', async () => {
    const broker = new Broker({
      contracts: contracts(notes, strict),
      engine: new TsEngine(),
    });
    const s = connect(broker, 'S', all);
    await s.call('subscribe', { topic: 'notes.v1', from: 'latest' });
    const p = connect(broker, 'P', { publish: ['notes.v1', 'strict.v1'], subscribe: [] });
    p.send({
      v: 1,
      t: 'publishes',
      p: {
        records: [
          { id: 'ok1', topic: 'notes.v1', value: 'one' },
          { id: 'invalid', topic: 'strict.v1', value: 'not a number' },
          { id: 'unknown', topic: 'nope.v1', value: 1 },
          { id: 'badkey', topic: 'notes.v1', key: 7, value: 'x' },
          { id: 'notopic', value: 'x' },
          { id: 'ok2', topic: 'notes.v1', value: 'two' },
        ],
      },
    });
    await flush();
    const got = answer(p.inbox);
    expect(got.get('ok1')?.ok).toBe(true);
    expect(got.get('ok2')?.ok).toBe(true);
    for (const id of ['invalid', 'unknown', 'badkey', 'notopic'])
      expect(got.get(id)?.ok).toBe(false);
    expect(s.values('notes.v1')).toEqual(['one', 'two']);
  });

  it('checks each record against the publisher grants', async () => {
    const broker = new Broker({ contracts: contracts(notes, strict), engine: new TsEngine() });
    const p = connect(broker, 'P', { publish: ['notes.v1'], subscribe: [] });
    p.send({
      v: 1,
      t: 'publishes',
      p: {
        records: [
          { id: 'mine', topic: 'notes.v1', value: 'one' },
          { id: 'theirs', topic: 'strict.v1', value: 1 },
        ],
      },
    });
    await flush();
    const got = answer(p.inbox);
    expect(got.get('mine')?.ok).toBe(true);
    const theirs = got.get('theirs');
    expect(theirs?.ok === false && theirs.error.code).toBe('forbidden');
  });

  it('drops a publishes without a records array, and records without an id', async () => {
    const broker = new Broker({ contracts: contracts(notes), engine: new TsEngine() });
    const p = connect(broker, 'P', all);
    p.send({ v: 1, t: 'publishes', p: { records: 'nope' } });
    p.send({ v: 1, t: 'publishes', p: { records: [{ topic: 'notes.v1', value: 'x' }, 5] } });
    await flush();
    expect(broker.dropped).toBe(3);
    expect(resultsOf(p.inbox)).toEqual([]);
  });

  it('answers memory records at once and persistent ones once written, in order per topic', async () => {
    const disk = new FakeDisk();
    const engine = new TsEngine({ storage: disk });
    const broker = new Broker({ contracts: contracts(notes, saved), engine });
    await engine.restore(await disk.open());
    const p = connect(broker, 'P', all);
    p.send({
      v: 1,
      t: 'publishes',
      p: {
        records: [
          { id: 'm1', topic: 'notes.v1', value: 'a' },
          { id: 'p1', topic: 'saved.v1', value: 'b' },
          { id: 'm2', topic: 'notes.v1', value: 'c' },
          { id: 'p2', topic: 'saved.v1', value: 'd' },
        ],
      },
    });
    await flush();
    const batches = resultsOf(p.inbox).map((b) => b.map((r) => r.re));
    // The memory records settle in the same microtask; the persistent ones
    // when their group commit is written, in a later `results`.
    expect(batches[0]).toEqual(['m1', 'm2']);
    expect(batches.slice(1).flat()).toEqual(['p1', 'p2']);
    const got = answer(p.inbox);
    for (const id of ['m1', 'm2', 'p1', 'p2']) expect(got.get(id)?.ok, id).toBe(true);
  });
});
