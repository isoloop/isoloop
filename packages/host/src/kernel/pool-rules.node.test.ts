// What the members of a pool do together, as tables (M2c, ADR 0001): no worker,
// page or clock. When a pool may sleep is in `idle.node.test.ts`.
import { describe, expect, it } from 'vitest';
import type { CrashReason, IsolateState, SupervisorEffect } from '../supervisor/machine';
import {
  crashesWith,
  membership,
  sharedCrash,
  sharedMessage,
  sleepless,
  wakeTogether,
} from './pool-rules';

const crash = (reason: CrashReason, message = 'm'): SupervisorEffect => ({
  k: 'emit',
  event: 'isolate:crash',
  data: { reason, message },
});
const moved: SupervisorEffect = {
  k: 'emit',
  event: 'isolate:state',
  data: { state: 'crashed', prev: 'running' },
};

describe('which crash a pool shares', () => {
  const cases: [CrashReason, boolean][] = [
    ['unresponsive', true],
    ['worker_error', true],
    ['error', false],
    ['ready_timeout', false],
    ['spawn_failed', false],
    ['render_format_mismatch', false],
    ['bus_failed', false],
  ];
  it.each(cases)('%s: %s', (reason, shared) => {
    const effects = [{ k: 'terminate' } as const, moved, crash(reason), moved];
    expect(sharedCrash(effects)).toEqual(shared ? { reason, message: 'm' } : undefined);
  });

  it('none without a crash', () => {
    expect(sharedCrash([])).toBeUndefined();
    expect(sharedCrash([moved, { k: 'terminate' }])).toBeUndefined();
    const other: SupervisorEffect = {
      k: 'emit',
      event: 'isolate:failed',
      data: { reason: 'worker_error', message: 'm' },
    };
    expect(sharedCrash([other])).toBeUndefined();
  });
});

describe('what the others are told', () => {
  const who = { manifest: { id: 'A' } };
  it('names the member a kill was aimed at', () => {
    const kill = { k: 'workerError', at: 0, message: 'x', pool: undefined } as const;
    expect(sharedMessage(who, 'p', kill, 'killed')).toBe(
      'pool "p" restarted: "A" took the worker down (killed)',
    );
  });

  it('names nobody when the worker failed or stopped beating', () => {
    const failed = { k: 'workerError', at: 0, message: 'x', pool: 'p' } as const;
    expect(sharedMessage(who, 'p', failed, 'boom')).toBe('boom');
    expect(sharedMessage(who, 'p', { k: 'tick', at: 0, pool: 'p' }, 'silent')).toBe('silent');
  });
});

const on = (worker: object | null) => ({ loaded: worker && { worker } });

describe('who crashes with a member', () => {
  const [w1, w2] = [{}, {}];
  const who = on(w1);
  const cases: [string, { loaded: { worker: object } | null }, boolean][] = [
    ['another on its worker', on(w1), true],
    ['itself', who, false],
    ['one on another worker', on(w2), false],
    ['one without a worker', on(null), false],
  ];
  it.each(cases)('%s: %s', (_, m, goes) => {
    expect(crashesWith(m, who, w1)).toBe(goes);
  });

  it('others still do once it has lost its own worker', () => {
    expect(crashesWith(on(w1), on(null), w1)).toBe(true);
  });
});

const one = (
  id: string,
  pool?: string,
  state: IsolateState = 'suspended',
  suspend?: 'never' | 'when-idle',
) => ({ id, manifest: { pool, suspend }, sup: { state }, idle: undefined });
const ids = (l: readonly { id: string }[] | undefined) => l?.map((x) => x.id).join('');

describe('who wakes together', () => {
  it('an isolate with a worker of its own wakes alone', () => {
    const a = one('a');
    expect(ids(wakeTogether(a, [one('b'), a, one('c', 'p')]))).toBe('a');
  });

  it('the sleeping members of its pool, in the order they were spawned', () => {
    const c = one('c', 'p');
    const all = [one('a', 'p'), one('b', 'q'), c, one('d'), one('e', 'p')];
    expect(ids(wakeTogether(c, all))).toBe('ace');
  });

  const states: [IsolateState, string][] = [
    ['loading', 'b'],
    ['running', 'b'],
    ['blocked', 'b'],
    ['restarting', 'b'],
    ['failed', 'b'],
    ['stopped', 'b'],
    ['suspended', 'ab'],
  ];
  it.each(states)('one that is %s: %s', (state, woken) => {
    const b = one('b', 'p');
    expect(ids(wakeTogether(b, [one('a', 'p', state), b]))).toBe(woken);
  });

  it('the one asked for goes along in any state', () => {
    const b = one('b', 'p', 'running');
    expect(ids(wakeTogether(b, [one('a', 'p'), b]))).toBe('ab');
  });
});

describe('who asks to sleep in vain', () => {
  const [asks, never, silent] = [
    one('a', 'p', 'loading', 'when-idle'),
    one('n', 'p', 'loading', 'never'),
    one('s', 'p', 'loading'),
  ];
  it('those in a pool with one that never sleeps, and who that is', () => {
    const found = sleepless('p', [silent, one('x', 'q'), asks, never]);
    expect([ids(found?.asks), ids(found?.never)]).toEqual(['a', 'sn']);
  });

  it('reads every pool first, then each member’s `suspend` twice', () => {
    const log: string[] = [];
    const noted = (id: string, pool: string) => ({
      ...one(id),
      manifest: {
        get pool() {
          log.push(`${id} pool`);
          return pool;
        },
        get suspend() {
          log.push(`${id} suspend`);
          return 'never' as const;
        },
      },
    });
    sleepless('p', [noted('a', 'p'), noted('b', 'p'), noted('x', 'q')]);
    const suspends = ['a suspend', 'b suspend'];
    expect(log).toEqual(['a pool', 'b pool', 'x pool', ...suspends, ...suspends]);
  });

  it('nobody when all may sleep, or none asks', () => {
    expect(sleepless('p', [asks, one('b', 'p', 'loading', 'when-idle')])).toBeUndefined();
    expect(sleepless('p', [never, silent])).toBeUndefined();
    expect(sleepless('p', [asks, one('x', 'q'), one('y')])).toBeUndefined();
    expect(sleepless('p', [])).toBeUndefined();
  });
});

describe('how a member connects to the bus', () => {
  it('by its pool and its token; an isolate of its own by neither', () => {
    expect(membership({ manifest: { pool: 'p' }, token: 't1' })).toEqual({
      pool: 'p',
      token: 't1',
    });
    expect(membership({ manifest: {}, token: undefined })).toEqual({});
    expect(membership({ manifest: { pool: 'p' }, token: undefined })).toEqual({});
  });
});
