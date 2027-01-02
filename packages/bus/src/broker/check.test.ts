// What a schema throws, or what reading its output throws, can be anything,
// even a value that has no text (#886). The publish is answered all the same.
import type { Grants } from '@isoloop/protocol';
import { describe, expect, it } from 'vitest';
import { connect, flush } from '../../test/memory-port';
import { contracts, topic } from '../contracts/topic';
import type { StandardSchemaV1 } from '../contracts/standard-schema';
import { TsEngine } from '../engine/ts-engine';
import { Broker } from './broker';

const ALL: Grants = { publish: ['*'], subscribe: ['*'] };

/** What a schema or a getter throws, and how the error names it. */
const THROWN = [
  ['a value with no text', () => Object.create(null) as unknown, 'a value with no text'],
  ['an error', () => new Error('no'), 'Error: no'],
] as const;

/** Takes every value but `'bad'`, for which it does `bad()`. */
const schema = (
  bad: () => StandardSchemaV1.Result<unknown> | Promise<StandardSchemaV1.Result<unknown>>,
): StandardSchemaV1<unknown, unknown> => ({
  '~standard': {
    version: 1,
    vendor: 'test',
    validate: (value) => (value === 'bad' ? bad() : { value }),
  },
});

const open = (
  of: StandardSchemaV1<unknown, unknown>,
  o: { dev?: boolean; durability?: 'memory' | 'persistent' } = {},
) => {
  const t = topic('t.v1', {
    schema: of,
    retention: { kind: 'last-n', n: 10 },
    durability: o.durability ?? 'memory',
  });
  const broker = new Broker({
    contracts: contracts(t),
    engine: new TsEngine(),
    dev: o.dev ?? false,
  });
  return { broker, a: connect(broker, 'A', ALL) };
};

describe.each(THROWN)('%s', (_name, thrown, text) => {
  const throwing = schema(() => {
    throw thrown();
  });
  const rejecting = schema(async () => {
    await Promise.resolve();
    throw thrown();
  });
  const unreadable = schema(() => ({
    value: {
      get late(): never {
        throw thrown();
      },
    },
  }));

  it.each([
    ['thrown by the schema', throwing, {}, 'invalid'],
    ['rejected with by the schema', rejecting, {}, 'invalid'],
    ['thrown as the output is copied', unreadable, { dev: true }, 'not_encodable'],
    ['thrown as it is encoded', unreadable, { durability: 'persistent' }, 'not_encodable'],
  ] as const)('%s: the publish rejects, and the next is taken', async (_how, of, o, code) => {
    const { broker, a } = open(of, o);
    const fromIsolate = a.call('publish', { topic: 't.v1', value: 'bad' });
    const fromHost = broker.publish({ kind: 'host' }, 't.v1', undefined, 'bad');
    const message: unknown = expect.stringContaining(text);
    const refused = { ok: false, error: { code, message } };
    expect(await fromIsolate).toMatchObject(refused);
    expect(await fromHost).toMatchObject(refused);
    expect(await a.call('publish', { topic: 't.v1', value: 'good' })).toMatchObject({ ok: true });
    a.send({ v: 1, t: 'subscribe', p: { topic: 't.v1', from: 'earliest' } });
    await flush();
    expect(a.records('t.v1').map((r) => r.value)).toEqual(['good']);
  });
});
