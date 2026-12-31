// When an isolate may sleep, as tables (ADR 0001): no worker, page or clock.
import type { IdleReport } from '@isoloop/protocol';
import { describe, expect, it } from 'vitest';
import type { IsolateState } from '../supervisor/machine';
import { suspendAfter, type Sleeper } from './idle';
import { isIdle } from './pool-rules';

const AT = 10_000;
const AFTER = 1000;
const suspend = { whenIdle: { afterMs: AFTER } };

const report = (o: Partial<IdleReport> = {}): IdleReport => ({
  sinceDeliveryMs: AFTER,
  inFlight: 0,
  holds: [],
  ...o,
});
type One = Sleeper & { hiddenSince?: number };
const one = (
  o: Partial<Sleeper['manifest']> & {
    state?: IsolateState;
    idle?: IdleReport | undefined;
    hiddenSince?: number;
  } = {},
): One => {
  const { state = 'running', hiddenSince, ...rest } = o;
  const { idle = report(), ...manifest } = rest;
  return {
    manifest: { suspend, ...manifest },
    sup: { state },
    idle: 'idle' in o ? o.idle : idle,
    ...(hiddenSince === undefined ? {} : { hiddenSince }),
  };
};
const idle = (m: One, ...others: One[]): boolean =>
  isIdle(m, [...others.slice(0, 1), m, ...others.slice(1)], AT, (x) => x.hiddenSince);

const surface = {};
const hold = { ageMs: 5, at: 'here' };

describe('after how long an isolate sleeps', () => {
  it.each([
    [undefined, undefined],
    ['never', undefined],
    ['when-idle', 60_000],
    [{ whenIdle: { afterMs: 1 } }, 1],
  ] as const)('%o: %o', (value, ms) => {
    expect(suspendAfter({ suspend: value })).toBe(ms);
  });
});

describe('an isolate of its own', () => {
  it.each<[string, One, boolean]>([
    ['idle for exactly its time', one(), true],
    ['one millisecond less', one({ idle: report({ sinceDeliveryMs: AFTER - 1 }) }), false],
    ['no report yet', one({ idle: undefined }), false],
    ['a hold', one({ idle: report({ holds: [hold] }) }), false],
    ['a call in flight', one({ idle: report({ inFlight: 1 }) }), false],
    ['never sleeps', one({ suspend: 'never' }), false],
    ['says nothing about sleep', one({ suspend: undefined }), false],
    [
      '`when-idle`, just before a minute',
      one({ suspend: 'when-idle', idle: report({ sinceDeliveryMs: 59_999 }) }),
      false,
    ],
    [
      '`when-idle`, after a minute',
      one({ suspend: 'when-idle', idle: report({ sinceDeliveryMs: 60_000 }) }),
      true,
    ],
    ['a visible surface', one({ surface }), false],
    ['a surface hidden for exactly its time', one({ surface, hiddenSince: AT - AFTER }), true],
    ['hidden a millisecond less', one({ surface, hiddenSince: AT - AFTER + 1 }), false],
    [
      'hidden long enough, with a record just now',
      one({ surface, hiddenSince: 0, idle: report({ sinceDeliveryMs: 0 }) }),
      false,
    ],
  ])('%s: %o', (_, m, sleeps) => {
    expect(idle(m)).toBe(sleeps);
  });

  it.each<[IsolateState, boolean]>([
    ['running', true],
    ['loading', false],
    ['blocked', false],
    ['suspended', false],
    ['crashed', false],
    ['restarting', false],
    ['stopped', false],
    ['failed', false],
  ])('%s: %o', (state, sleeps) => {
    expect(idle(one({ state }))).toBe(sleeps);
  });

  it('asks about visibility only for a surface that is idle otherwise', () => {
    const asked: One[] = [];
    const ask = (m: One): number | undefined => {
      asked.push(m);
      return undefined;
    };
    const shown = one({ surface });
    const headless = one();
    const busy = one({ surface, idle: report({ inFlight: 1 }) });
    for (const m of [headless, busy, shown]) isIdle(m, [headless, busy, shown], AT, ask);
    expect(asked).toEqual([shown]);
  });
});

describe('a pool sleeps as a whole', () => {
  const pool = 'p';
  const cases: [string, One, boolean][] = [
    ['is idle', one({ pool }), true],
    ['had a record just now', one({ pool, idle: report({ sinceDeliveryMs: 0 }) }), false],
    ['holds itself awake', one({ pool, idle: report({ holds: [hold] }) }), false],
    ['is visible', one({ pool, surface }), false],
    ['is hidden long enough', one({ pool, surface, hiddenSince: 0 }), true],
    ['never sleeps', one({ pool, suspend: 'never' }), false],
    ['sleeps after a longer time', one({ pool, suspend: 'when-idle' }), false],
    ['sleeps already', one({ pool, state: 'suspended' }), true],
    ['sleeps already and would never', one({ pool, state: 'suspended', suspend: 'never' }), true],
    ['was stopped', one({ pool, state: 'stopped' }), true],
    ['has failed', one({ pool, state: 'failed' }), true],
    ['loads', one({ pool, state: 'loading', idle: undefined }), false],
    ['is blocked', one({ pool, state: 'blocked' }), false],
    ['restarts', one({ pool, state: 'restarting' }), false],
  ];
  it.each(cases)('the second or third member %s', (_, other, sleeps) => {
    expect(idle(one({ pool }), other, one({ pool }))).toBe(sleeps);
    expect(idle(one({ pool }), one({ pool }), other)).toBe(sleeps);
  });

  it('nothing outside the pool counts', () => {
    const busy = { idle: report({ inFlight: 1 }) };
    expect(idle(one({ pool }), one({ pool: 'q', ...busy }), one(busy))).toBe(true);
    expect(idle(one(), one({ pool, ...busy }), one(busy))).toBe(true);
  });
});
