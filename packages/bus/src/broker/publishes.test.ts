// M5b spike (prototype A): several publishes in one `publishes` message,
// answered by one `results`.
import type { BusToIsolate, Grants } from '@isoloop/protocol';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { connect, flush } from '../../test/memory-port';
import { Broker } from './broker';
import { TsEngine } from '../engine/ts-engine';
import { contracts, topic, unchecked } from '../contracts/topic';

const items = topic('cart.items.v1', {
  schema: z.object({ sku: z.string() }),
  retention: { kind: 'last-n', n: 100 },
});
const notes = topic('notes.v1', {
  schema: unchecked<string>(),
  retention: { kind: 'last-n', n: 100 },
});
const all: Grants = { publish: ['*'], subscribe: ['*'] };

const setup = () =>
  new Broker({ contracts: contracts(items, notes), engine: new TsEngine(), now: () => 1 });

const results = (inbox: BusToIsolate[]) =>
  inbox.flatMap((m) => (m.t === 'results' ? [m.p.results] : []));

describe('publishes (M5b prototype A)', () => {
  it('appends in order and answers every record in one results message', async () => {
    const broker = setup();
    const a = connect(broker, 'A', all);
    const s = connect(broker, 'S', all);
    s.send({ v: 1, t: 'subscribe', p: { topic: 'notes.v1', from: 'earliest' } });
    await flush();
    a.send({
      v: 1,
      t: 'publishes',
      p: {
        records: [
          { id: 'p1', topic: 'notes.v1', value: 'a', key: 'k' },
          { id: 'p2', topic: 'notes.v1', value: 'b', key: 'k' },
          { id: 'p3', topic: 'notes.v1', value: 'c' },
        ],
      },
    });
    await flush();
    expect(results(a.inbox)).toEqual([
      [
        { re: 'p1', p: { ok: true, value: { offset: 0 } } },
        { re: 'p2', p: { ok: true, value: { offset: 1 } } },
        { re: 'p3', p: { ok: true, value: { offset: 2 } } },
      ],
    ]);
    expect(a.inbox.some((m) => m.t === 'result')).toBe(false);
    expect(s.values('notes.v1')).toEqual(['a', 'b', 'c']);
    // The three records reach the subscriber in one deliver.
    expect(s.inbox.filter((m) => m.t === 'deliver')).toHaveLength(1);
  });

  it('rejects only the records that fail, and appends the rest', async () => {
    const broker = setup();
    const a = connect(broker, 'A', { publish: ['cart.*'], subscribe: ['*'] });
    a.send({
      v: 1,
      t: 'publishes',
      p: {
        records: [
          { id: 'ok1', topic: 'cart.items.v1', value: { sku: 'x' } },
          { id: 'bad', topic: 'cart.items.v1', value: { sku: 1 } },
          { id: 'denied', topic: 'notes.v1', value: 'n' },
          { id: 'unknown', topic: 'cart.nope.v1', value: 1 },
          { id: 'key', topic: 'cart.items.v1', key: 7, value: { sku: 'y' } },
          { id: 'ok2', topic: 'cart.items.v1', value: { sku: 'z' } },
        ],
      },
    });
    await flush();
    const [batch] = results(a.inbox);
    const byId = Object.fromEntries((batch ?? []).map((r) => [r.re, r.p]));
    expect(byId['ok1']).toEqual({ ok: true, value: { offset: 0 } });
    expect(byId['bad']).toMatchObject({ ok: false, error: { code: 'invalid' } });
    expect(byId['denied']).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(byId['unknown']).toMatchObject({ ok: false, error: { code: 'unknown_topic' } });
    expect(byId['key']).toMatchObject({ ok: false, error: { code: 'invalid' } });
    expect(byId['ok2']).toEqual({ ok: true, value: { offset: 1 } });
  });

  it('drops records without an id and a message without a records array', async () => {
    const broker = setup();
    const a = connect(broker, 'A', all);
    a.send({ v: 1, t: 'publishes', p: { records: 'no' } });
    a.send({ v: 1, t: 'publishes', p: { records: [{ topic: 'notes.v1', value: 'x' }] } });
    await flush();
    expect(results(a.inbox)).toEqual([]);
    expect(broker.dropped).toBe(2);
  });

  it('keeps the old single publish working beside it', async () => {
    const broker = setup();
    const a = connect(broker, 'A', all);
    expect(await a.call('publish', { topic: 'notes.v1', value: 'x' })).toEqual({
      ok: true,
      value: { offset: 0 },
    });
  });
});
