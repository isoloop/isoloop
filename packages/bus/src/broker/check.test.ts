// What a schema throws, or what reading its output throws, can be anything,
// even a value that has no text (#886). The publish is answered all the same.
import type { Grants, SeedEvent } from '@isoloop/protocol';
import { describe, expect, it } from 'vitest';
import { FakeDisk } from '../../test/fake-disk';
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

const throwNoText = (): never => {
  const thrown: unknown = Object.create(null);
  throw thrown;
};
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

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
  o: { dev?: boolean; durability?: 'memory' | 'persistent'; disk?: FakeDisk } = {},
) => {
  const t = topic('t.v1', {
    schema: of,
    reply: unchecked<unknown>(),
    retention: { kind: 'last-n', n: 10 },
    durability: o.durability ?? 'memory',
  });
  const broker = new Broker({
    contracts: contracts(t),
    engine: new TsEngine(o.disk ? { storage: o.disk } : {}),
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

/** Each throws as the broker reads it, or looks for a `then` on it. */
const UNREADABLE = [
  ['a revoked proxy', () => revoked()],
  ['a proxy whose `get` throws', () => new Proxy({}, { get: throwNoText })],
  ['a proxy whose traps throw', () => trapped()],
  [
    'a result whose `value` throws',
    () => ({
      get value() {
        return throwNoText();
      },
    }),
  ],
  [
    'a result whose `issues` throw',
    () => ({
      get issues() {
        return throwNoText();
      },
    }),
  ],
  ['issues that are a revoked proxy', () => ({ issues: revoked() })],
  ['an issue that is `null`', () => ({ issues: [null] })],
  ['nothing', () => undefined],
] as const;

/** `'slow'` takes 20 ms, so what is published right after it is queued. */
const slowOr = (bad: () => unknown): StandardSchemaV1<unknown, unknown> => ({
  '~standard': {
    version: 1,
    vendor: 'test',
    validate: (value) => {
      if (value === 'slow') return sleep(20).then(() => ({ value }));
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- no schema should return these
      return value === 'bad' ? (bad() as { value: unknown }) : { value };
    },
  },
});
const publish = (a: ReturnType<typeof connect>, value: string, name = 't.v1') =>
  a.call('publish', { topic: name, value });

describe('a schema that returns what can’t be read', () => {
  const INVALID = { ok: false, error: { code: 'invalid' } };
  const OK = { ok: true };

  it.each(UNREADABLE)('%s: rejects with invalid, alone on its topic', async (_what, bad) => {
    const { a } = open(slowOr(bad));
    expect(await publish(a, 'bad')).toMatchObject(INVALID);
    expect(await publish(a, 'good')).toMatchObject(OK);
  });

  it.each(UNREADABLE)(
    '%s: the same behind another publish, and the topic goes on',
    async (_what, bad) => {
      const { a, broker } = open(slowOr(bad));
      const answers: unknown[] = [];
      const host = (id: string, value: string): void =>
        broker.request('t.v1', undefined, value, { id, timeoutMs: 1000 }, (r) => answers.push(r));
      const calls = ['slow', 'bad', 'good', 'bad', 'good'].map((v) => publish(a, v));
      host('h1', 'bad');
      expect(await Promise.all(calls)).toMatchObject([OK, INVALID, OK, INVALID, OK]);
      expect(answers).toMatchObject([INVALID]);
      expect(await publish(a, 'good')).toMatchObject(OK);
    },
  );

  it.each(UNREADABLE)(
    '%s: the same while the topic seeds, in the seed and with `follow`',
    async (_what, bad) => {
      const old = topic('t.v1', {
        schema: unchecked<string>(),
        retention: { kind: 'last-n', n: 10 },
      });
      const next = topic('t.v2', {
        schema: slowOr(bad),
        retention: { kind: 'last-n', n: 10 },
        seed: { from: old, follow: true, map: (v: string): string => v },
      });
      const engine = new TsEngine();
      const events: SeedEvent[] = [];
      const broker = new Broker({
        contracts: contracts(old, next),
        engine,
        onSeed: (e) => events.push(e),
      });
      for (const value of ['slow', 'bad', 'good'])
        engine.append(old.name, { value, ts: 0, producer: 'X' });
      const seeded = broker.seed();
      const a = connect(broker, 'A', ALL);
      const during = ['bad', 'good'].map((v) => publish(a, v, next.name));
      await seeded;
      expect(await Promise.all(during)).toMatchObject([INVALID, OK]);
      for (const v of ['slow', 'bad', 'good']) void publish(a, v, old.name);
      await sleep(60);
      expect(engine.read(next.name, 0, 10).map((r) => r.value)).toEqual([
        'slow',
        'good',
        'good',
        'slow',
        'good',
      ]);
      expect(events.filter((e) => e.kind === 'rejected')).toMatchObject([
        { offset: 1, code: 'invalid' },
        { offset: 4, code: 'invalid' },
      ]);
    },
  );

  it.each(UNREADABLE)('%s, from a `reply` schema: both sides get an error', async (_what, bad) => {
    expect(await replied(slowOr(bad), false)).toMatchObject([
      INVALID,
      { ok: false, error: { code: 'reply_invalid' } },
    ]);
  });

  it('a result with a readable `value` and a `then` that throws is taken, alone and queued', async () => {
    const result = new Proxy(
      { value: 'bad' },
      { get: (t, k) => (k === 'then' ? throwNoText() : Reflect.get(t, k)) as unknown },
    );
    const { a } = open(slowOr(() => result));
    expect(await publish(a, 'bad')).toMatchObject(OK);
    const queued = ['slow', 'bad', 'good'].map((v) => publish(a, v));
    expect(await Promise.all(queued)).toMatchObject([OK, OK, OK]);
  });

  it('a promise that settles with one rejects with invalid', async () => {
    const { a } = open(slowOr(() => sleep(1).then(() => trapped())));
    expect(await publish(a, 'bad')).toMatchObject(INVALID);
    expect(await publish(a, 'good')).toMatchObject(OK);
  });

  it('issues whose message or path can’t be copied go out as text', async () => {
    const noText: unknown = Object.create(null);
    const issues = [{ message: () => 'x', path: [{ key: noText }, 1, Symbol('s')] }];
    const { a } = open(slowOr(() => ({ issues })));
    expect(structuredClone(await publish(a, 'bad'))).toMatchObject({
      error: { code: 'invalid', issues: [{ path: [NO_TEXT, 1, 'Symbol(s)'] }] },
    });
  });
});

/** An isolate's reply to a host request, checked by `of`: what the isolate gets, then the host. */
async function replied(
  of: StandardSchemaV1<unknown, unknown>,
  dev: boolean,
  durability: 'memory' | 'persistent' = 'memory',
): Promise<unknown[]> {
  const t = topic('t.v1', {
    schema: unchecked<unknown>(),
    reply: of,
    retention: { kind: 'last-n', n: 10 },
    durability,
  });
  const broker = new Broker({ contracts: contracts(t), engine: new TsEngine(), dev });
  const a = connect(broker, 'A', ALL);
  await a.call('subscribe', { topic: 't.v1', from: 'earliest' });
  const host: unknown[] = [];
  // Copied, as the bus worker's port does.
  const post = (r: unknown): void => void host.push(structuredClone(r));
  broker.request('t.v1', undefined, 'q', { id: 'h1', timeoutMs: 1000 }, post);
  await flush();
  const isolate = await a.call('reply', { topic: 't.v1', offset: 0, value: 'bad' });
  await flush();
  return [isolate, ...host];
}

describe('a reply whose checked value can’t be copied', () => {
  const REFUSED = [
    { ok: false, error: { code: 'not_encodable' } },
    { ok: false, error: { code: 'reply_invalid' } },
  ];
  const BAD = [
    [
      'a getter that throws',
      () => ({
        get late() {
          return throwNoText();
        },
      }),
    ],
    ['a function', () => () => {}],
    ['a revoked proxy', () => revoked()],
  ] as const;

  it.each(
    BAD.flatMap(([what, value]) =>
      (['memory', 'persistent'] as const).flatMap((durability) =>
        [false, true].map((dev) => ({ what, value, durability, dev })),
      ),
    ),
  )(
    '$what, $durability topic, dev $dev: both sides get an error',
    async ({ value, durability, dev }) => {
      const of = schema(() => ({ value: value() }));
      expect(await replied(of, dev, durability)).toMatchObject(REFUSED);
      const later = schema(() => sleep(1).then(() => ({ value: value() })));
      expect(await replied(later, dev, durability)).toMatchObject(REFUSED);
    },
  );

  it('asked by an isolate: the same, and the next request is answered', async () => {
    const t = topic('t.v1', {
      schema: unchecked<unknown>(),
      reply: schema(() => ({ value: () => {} })),
      retention: { kind: 'last-n', n: 10 },
    });
    const broker = new Broker({ contracts: contracts(t), engine: new TsEngine() });
    const a = connect(broker, 'A', ALL);
    const b = connect(broker, 'B', ALL);
    await a.call('subscribe', { topic: 't.v1', from: 'earliest' });
    const answers = [0, 1].map((n) =>
      b.call('request', { topic: 't.v1', value: n, timeoutMs: 1000 }),
    );
    await flush();
    const replies = ['bad', 'fine'].map((value, offset) =>
      a.call('reply', { topic: 't.v1', offset, value }),
    );
    expect(await Promise.all(replies)).toMatchObject([REFUSED[0], { ok: true }]);
    expect(await Promise.all(answers)).toMatchObject([REFUSED[1], { ok: true, value: 'fine' }]);
  });
});

it.each([
  ['alone', []],
  ['behind another publish', ['slow']],
])(
  'an output that throws only when it is stored, %s: rejects, and the topic goes on',
  async (_how, before) => {
    const { a } = open(
      {
        '~standard': {
          version: 1,
          vendor: 'test',
          validate: (value) => {
            if (value === 'slow') return sleep(20).then(() => ({ value }));
            let reads = 0;
            const once = {
              get late() {
                return ++reads > 1 ? throwNoText() : 1;
              },
            };
            return { value: value === 'bad' ? once : value };
          },
        },
      },
      { durability: 'persistent', disk: new FakeDisk() },
    );
    const calls = [...before, 'bad', 'good'].map((value) =>
      a.call('publish', { topic: 't.v1', value }),
    );
    expect((await Promise.all(calls)).slice(-2)).toMatchObject([
      { ok: false, error: { code: 'not_encodable' } },
      { ok: true, value: { offset: before.length } },
    ]);
  },
);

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
