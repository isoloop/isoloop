// What a schema throws, or what reading its output throws, can be anything,
// even a value that has no text (#886). The publish is answered all the same.
import type { Grants, SeedEvent } from '@isoloop/protocol';
import { describe, expect, it } from 'vitest';
import { connect, flush } from '../../test/memory-port';
import { contracts, topic, unchecked } from '../contracts/topic';
import type { StandardSchemaV1 } from '../contracts/standard-schema';
import { TsEngine } from '../engine/ts-engine';
import { Broker } from './broker';

const ALL: Grants = { publish: ['*'], subscribe: ['*'] };

/** `instanceof` throws on both of these, as `String()` does. */
const revoked = (): object => {
  const { proxy, revoke } = Proxy.revocable({}, {});
  revoke();
  return proxy;
};
const trapped = (): object =>
  new Proxy(
    {},
    {
      get: () => {
        throw new Error('trap');
      },
      getPrototypeOf: () => {
        throw new Error('trap');
      },
    },
  );

const NO_TEXT = 'a value with no text';
/** What a schema or a getter throws, and how the error names it. */
const THROWN = [
  ['an object with no prototype', () => Object.create(null) as unknown, NO_TEXT],
  ['a revoked proxy', revoked, NO_TEXT],
  ['a proxy whose traps throw', trapped, NO_TEXT],
  ['an error', () => new Error('not this'), 'not this'],
  [
    'an error whose message has no text',
    () => Object.defineProperty(new Error(), 'message', { value: Object.create(null) }),
    NO_TEXT,
  ],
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
    reply: unchecked<unknown>(),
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
    {
      const answers: unknown[] = [];
      const ask = { id: 'h1', timeoutMs: 1000 };
      broker.request('t.v1', undefined, 'bad', ask, (r) => answers.push(r));
      await flush();
      expect(answers).toMatchObject([refused]);
    }
    expect(await a.call('publish', { topic: 't.v1', value: 'good' })).toMatchObject({ ok: true });
    a.send({ v: 1, t: 'subscribe', p: { topic: 't.v1', from: 'earliest' } });
    await flush();
    expect(a.records('t.v1').map((r) => r.value)).toEqual(['good']);
  });
});

describe('a schema that returns what can’t be read', () => {
  it.each([
    ['a revoked proxy', () => revoked()],
    ['a proxy whose traps throw', () => trapped()],
    [
      'a promise of a proxy whose traps throw',
      async () => {
        await Promise.resolve();
        const thrown: unknown = trapped();
        throw thrown;
      },
    ],
    ['issues that are a revoked proxy', () => ({ issues: revoked() })],
    ['an issue that is `null`', () => ({ issues: [null] })],
  ])('%s: the publish rejects with invalid', async (_what, result) => {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- no schema should return these
    const { a } = open(schema(result as () => never));
    expect(await a.call('publish', { topic: 't.v1', value: 'bad' })).toMatchObject({
      ok: false,
      error: { code: 'invalid' },
    });
  });

  it('issues whose message or path can’t be copied go out as text', async () => {
    const noText: unknown = Object.create(null);
    const issues = [{ message: () => 'x', path: [{ key: noText }, 1, Symbol('s')] }];
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- no schema should return these
    const { a } = open(schema((() => ({ issues })) as unknown as () => never));
    const r = await a.call('publish', { topic: 't.v1', value: 'bad' });
    expect(structuredClone(r)).toMatchObject({
      error: { code: 'invalid', issues: [{ path: [NO_TEXT, 1, 'Symbol(s)'] }] },
    });
  });
});

it.each(THROWN)(
  '%s, thrown by a seed’s `map`: the record is rejected, and the rest copied',
  async (_name, thrown, text) => {
    const old = topic('t.v1', {
      schema: unchecked<number>(),
      retention: { kind: 'last-n', n: 10 },
    });
    const next = topic('t.v2', {
      schema: unchecked<number>(),
      retention: { kind: 'last-n', n: 10 },
      seed: {
        from: old,
        follow: true,
        map: (v: number) => {
          if (v < 0) throw thrown();
          return v;
        },
      },
    });
    const engine = new TsEngine();
    const events: SeedEvent[] = [];
    const broker = new Broker({
      contracts: contracts(old, next),
      engine,
      onSeed: (e) => events.push(e),
    });
    for (const value of [-1, 1]) engine.append(old.name, { value, ts: 0, producer: 'X' });
    await broker.seed();
    // `follow` runs `map` in the publish of the old topic.
    const a = connect(broker, 'A', ALL);
    for (const value of [-2, 2]) void a.call('publish', { topic: old.name, value });
    await flush();
    expect(engine.read(next.name, 0, 10).map((r) => r.value)).toEqual([1, 2]);
    const message: unknown = expect.stringContaining(text);
    expect(events.filter((e) => e.kind === 'rejected')).toMatchObject(
      [0, 2].map((offset) => ({ offset, code: 'invalid', issues: [{ message }] })),
    );
  },
);
