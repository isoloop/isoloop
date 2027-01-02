import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SUPERVISOR_CONFIG,
  initialSupervision,
  type IsolateState,
  type SupervisorConfig,
} from '../supervisor/machine';
import {
  initialRecovery,
  isDown,
  recoveryStep,
  type BusRecovery,
  type OpenCall,
  type RecoveryEffect,
  type RecoveryInput,
} from './recovery';

/** A message for the bus: only which one it is matters. */
type Q = { msg: string };
const q = (msg: string): Q => ({ msg });

type State = BusRecovery<Q>;
type Input = RecoveryInput<Q>;
type Effect = RecoveryEffect<Q>;

const cfg: SupervisorConfig = {
  ...DEFAULT_SUPERVISOR_CONFIG,
  maxRestarts: 2,
  backoff: { initialMs: 20, factor: 1, maxMs: 20 },
};

/** A bus whose supervisor is in `state`: `live` while a worker would run. */
const at = (state: IsolateState, extra: Partial<State> = {}): State => ({
  ...initialRecovery<Q>(0),
  sup: { ...initialSupervision(0), state },
  live: state === 'loading' || state === 'running' || state === 'blocked',
  ...extra,
});
const step = (s: State, input: Input): { s: State; effects: Effect[] } =>
  recoveryStep(s, input, cfg, 0);

/** Feeds inputs in order, collecting the effects of each. */
function run(s: State, inputs: Input[]): { s: State; effects: Effect[][] } {
  const effects: Effect[][] = [];
  for (const input of inputs) {
    const out = step(s, input);
    s = out.s;
    effects.push(out.effects);
  }
  return { s, effects };
}

const crash = (ms = 5): Input => ({ k: 'workerError', at: ms, message: 'boom' });
const crashed: Effect = { k: 'crash', reason: 'worker_error', message: 'boom' };
const spawn: Effect = { k: 'spawn', afterMs: 20 };
const noSpawn: Input = { k: 'spawnFailed', at: 5, message: 'no worker' };
const contracts = { code: 'contracts_failed', message: 'broken' } as const;
const loop = {
  reason: 'worker_error',
  message: 'boom (2 restarts in 60000 ms)',
} as const;
/** The supervisor of a bus that has used up its restarts. */
const last = (state: IsolateState): Partial<State> => ({
  sup: { ...initialSupervision(0), state, window: [1, 2], restarts: 2 },
});

describe('bus recovery: state, input, new state, effects', () => {
  it.each<[string, State, Input, Partial<State>, Effect[]]>([
    [
      'the first bus starts: it follows none',
      at('restarting', { queue: [q('a'), q('b')] }),
      { k: 'started' },
      { live: true, gen: 0, queue: [q('a'), q('b')], restarts: 0 },
      [{ k: 'boot', safeMode: false, restart: false }],
    ],
    [
      'the third bus starts: what waits is still there, and nothing after `boot` is assumed',
      at('restarting', { gen: 2, restarts: 1, readyAt: 4, queue: [q('a')] }),
      { k: 'started' },
      { live: true, gen: 2, queue: [q('a')], restarts: 1, readyAt: undefined },
      [{ k: 'boot', safeMode: false, restart: true }],
    ],
    [
      '`boot` is sent: responders come before what waits, and nothing after it is assumed',
      at('restarting', { live: true, gen: 2, restarts: 1, queue: [q('a'), q('b')] }),
      { k: 'booted' },
      { live: true, gen: 2, queue: [], restarts: 1 },
      [
        { k: 'responders', gen: 2 },
        { k: 'send', items: [q('a'), q('b')] },
      ],
    ],
    [
      'the queue of the first bus is out: no restart to report',
      at('restarting', { live: true }),
      { k: 'spawned', at: 1 },
      { live: true, restarts: 0 },
      [
        { k: 'taps', gen: 0 },
        { k: 'reconnect', gen: 0 },
      ],
    ],
    [
      'the queue of the third bus is out: the restart, the taps, then the connections',
      at('restarting', {
        live: true,
        gen: 2,
        restarts: 1,
        sup: { ...initialSupervision(0), restarts: 4 },
      }),
      { k: 'spawned', at: 1 },
      { live: true, gen: 2, restarts: 2 },
      [
        { k: 'restart', restarts: 4 },
        { k: 'taps', gen: 2 },
        { k: 'reconnect', gen: 2 },
      ],
    ],
    [
      '`ready`',
      at('loading'),
      { k: 'ready', at: 7 },
      { live: true, everReady: true, readyAt: 7 },
      [],
    ],
    [
      'a crash while loading, with messages waiting: they stay',
      at('loading', { queue: [q('a')] }),
      crash(),
      { live: false, gen: 1, loadCrashes: 1, queue: [q('a')] },
      [{ k: 'terminate' }, crashed, spawn],
    ],
    [
      'a crash of the third bus',
      at('running', { gen: 2, readyAt: 0, everReady: true, restarts: 2 }),
      crash(9000),
      { live: false, gen: 3, loadCrashes: 0, everReady: true, restarts: 2 },
      [{ k: 'terminate' }, crashed, spawn],
    ],
    [
      'a crash while the queue goes out changes nothing: the supervisor has not heard of the bus yet',
      at('restarting', { live: true, gen: 1 }),
      crash(),
      { live: true, gen: 1, loadCrashes: 0 },
      [],
    ],
    [
      'a crash loop, with a bus running and messages waiting',
      at('running', { ...last('running'), gen: 2, queue: [q('a')] }),
      crash(),
      { live: false, gen: 3, queue: [] },
      [
        { k: 'terminate' },
        crashed,
        { k: 'failed', failure: loop },
        { k: 'deadEnds', message: loop.message },
      ],
    ],
    [
      'the first worker cannot be created: there is none to end',
      at('restarting', { queue: [q('a')] }),
      noSpawn,
      { live: false, gen: 0, queue: [q('a')], restarts: 0 },
      [{ k: 'crash', reason: 'spawn_failed', message: 'no worker' }, spawn],
    ],
    [
      'a later worker cannot be created',
      at('restarting', { gen: 2, restarts: 1, queue: [q('a')] }),
      noSpawn,
      { live: false, gen: 2, queue: [q('a')], restarts: 1 },
      [{ k: 'crash', reason: 'spawn_failed', message: 'no worker' }, spawn],
    ],
    [
      'the last worker allowed cannot be created',
      at('restarting', { ...last('restarting'), gen: 2, queue: [q('a')] }),
      noSpawn,
      { live: false, gen: 2, queue: [] },
      [
        { k: 'crash', reason: 'spawn_failed', message: 'no worker' },
        {
          k: 'failed',
          failure: { reason: 'spawn_failed', message: 'no worker (2 restarts in 60000 ms)' },
        },
        { k: 'deadEnds', message: 'no worker (2 restarts in 60000 ms)' },
      ],
    ],
    [
      'destroyed while a bus runs',
      at('running', { gen: 1 }),
      { k: 'destroyed' },
      { live: false, gen: 1 },
      [],
    ],
    [
      'destroyed during a restart',
      at('restarting', { gen: 1, queue: [q('a')] }),
      { k: 'destroyed' },
      { live: false, gen: 1, queue: [q('a')] },
      [],
    ],
    [
      'a message to send waits behind the others',
      at('restarting', { queue: [q('a')] }),
      { k: 'queue', q: q('b') },
      { queue: [q('a'), q('b')] },
      [],
    ],
  ])('%s', (_, s, input, want, effects) => {
    const before = structuredClone(s);
    const out = step(s, input);
    expect(out.effects).toEqual(effects);
    expect(out.s).toMatchObject(want);
    // A step returns a new state and leaves the old one as it was.
    expect(s).toEqual(before);
  });

  it('`unqueue` takes out the one it names, not one like it', () => {
    const [first, second, third] = [q('a'), q('a'), q('b')];
    const out = step(at('restarting', { queue: [first, second, third] }), {
      k: 'unqueue',
      q: second,
    });
    expect(out.s.queue).toHaveLength(2);
    expect(out.s.queue[0]).toBe(first);
    expect(out.s.queue[1]).toBe(third);
  });
});

describe('a contracts error', () => {
  it.each<[string, State, Partial<State>, number]>([
    ['with a bus running', at('running', { gen: 1, queue: [q('a')] }), { gen: 2 }, 1],
    ['with none running', at('restarting', { gen: 1, queue: [q('a')] }), { gen: 1 }, 0],
  ])('%s: down at once, with nothing left waiting', (_, s, want, terminates) => {
    expect(isDown(s)).toBe(false);
    const out = step(s, { k: 'fatal', failure: contracts });
    expect(out.s).toMatchObject({ live: false, fatal: true, queue: [], ...want });
    expect(isDown(out.s)).toBe(true);
    expect(out.effects.filter((fx) => fx.k === 'terminate')).toHaveLength(terminates);
    expect(out.effects.filter((fx) => fx.k === 'failed')).toEqual([
      { k: 'failed', failure: contracts },
    ]);
    // Isolates get no port that rejects: the kernel can't start.
    expect(out.effects.filter((fx) => fx.k === 'deadEnds')).toEqual([]);
    // The host's watches are told, after the page is (#893).
    expect(out.effects.at(-1)).toEqual({ k: 'watchFailed', message: contracts.message });
  });
});

const KINDS = [
  ['publish', true],
  ['request', true],
  ['drop', false],
  ['read', false],
] as const;
/** One open call of each kind, made in generation `gen`. */
const open = (when: string, gen: number): OpenCall<Q>[] =>
  KINDS.map(([kind, resend]) => ({ id: `${when} ${kind}`, q: q(`${when} ${kind}`), resend, gen }));

describe('the calls open when a bus dies', () => {
  it('publishes and requests go to the next bus together, in order; drops and reads reject', () => {
    const { s, effects } = step(at('restarting', { gen: 1 }), {
      k: 'lost',
      calls: open('sent', 0),
    });
    expect(s.queue).toEqual([q('sent publish'), q('sent request')]);
    expect(effects).toEqual([{ k: 'reject', ids: ['sent drop', 'sent read'] }]);
  });

  it('those made since it died are in the queue already: each waits there once, and none rejects', () => {
    const calls = open('new', 1);
    const queue = [q('attach'), ...calls.map((c) => c.q)];
    const out = step(at('restarting', { gen: 1, queue }), { k: 'lost', calls });
    expect(out.s.queue).toEqual(queue);
    expect(out.effects).toEqual([{ k: 'reject', ids: [] }]);
  });

  it('those of an earlier bus, of the dead one, and made since', () => {
    const waiting = open('new', 3);
    const s = at('restarting', { gen: 3, queue: waiting.map((c) => c.q) });
    const calls = [...open('early', 0), ...open('sent', 2), ...waiting];
    const out = step(s, { k: 'lost', calls });
    // Not in which order: only that each goes out once.
    expect(out.s.queue).toHaveLength(8);
    expect(new Set(out.s.queue.map((x) => x.msg))).toEqual(
      new Set([
        ...waiting.map((c) => c.q.msg),
        'early publish',
        'early request',
        'sent publish',
        'sent request',
      ]),
    );
    expect(out.effects).toEqual([
      { k: 'reject', ids: ['early drop', 'early read', 'sent drop', 'sent read'] },
    ]);
  });

  it.each<[string, State]>([
    ['a crash loop', at('failed', { gen: 1 })],
    ['a contracts error', at('running', { live: false, fatal: true, gen: 1 })],
  ])(
    'after %s: drops and reads reject the same way, and nothing waits for a bus that never comes',
    (_, s) => {
      const out = step(s, { k: 'lost', calls: open('sent', 0) });
      expect(out.s.queue).toEqual([]);
      expect(out.effects).toEqual([{ k: 'reject', ids: ['sent drop', 'sent read'] }]);
    },
  );
});

/** A worker that starts, and has sent what waited. */
const start = (ms: number): Input[] => [
  { k: 'started' },
  { k: 'booted' },
  { k: 'spawned', at: ms },
];

describe('several steps', () => {
  it('a second crash before the first restart, by a worker that cannot be created: one end, one generation, then one bus', () => {
    const { s, effects } = run(at('loading'), [
      crash(1),
      { k: 'lost', calls: open('sent', 0) },
      noSpawn,
      ...start(6),
    ]);
    expect(effects.flat().map((fx) => fx.k)).toEqual([
      'terminate',
      'crash',
      'spawn',
      'reject',
      'crash',
      'spawn',
      'boot',
      'responders',
      'send',
      'restart',
      'taps',
      'reconnect',
    ]);
    expect(effects[4]?.at(-1)).toEqual({
      k: 'send',
      items: [q('sent publish'), q('sent request')],
    });
    expect(s).toMatchObject({ live: true, gen: 1, restarts: 1, queue: [] });
  });

  it('no restart is reported before a bus ever ran', () => {
    const { s, effects } = run(at('restarting'), [noSpawn, noSpawn, ...start(6)]);
    expect(effects.flat().filter((fx) => fx.k === 'restart' || fx.k === 'terminate')).toEqual([]);
    expect(s).toMatchObject({ gen: 0, restarts: 0 });
  });

  it('each bus after the first gets the next generation, and counts as one restart', () => {
    const { s, effects } = run(at('restarting'), [
      ...start(0),
      crash(1),
      ...start(2),
      crash(3),
      ...start(4),
    ]);
    expect(effects.flat().filter((fx) => fx.k === 'reconnect')).toEqual(
      [0, 1, 2].map((gen) => ({ k: 'reconnect', gen })),
    );
    expect(effects.flat().filter((fx) => fx.k === 'boot')).toEqual([
      { k: 'boot', safeMode: false, restart: false },
      { k: 'boot', safeMode: false, restart: true },
      // Both crashed while loading.
      { k: 'boot', safeMode: true, restart: true },
    ]);
    expect(s).toMatchObject({ gen: 2, restarts: 2 });
  });

  it('a bus that is gone is not ended again: the supervisor may still judge it after a contracts error', () => {
    const s = at('blocked', { live: false, fatal: true, gen: 1 });
    const out = step(s, { k: 'tick', at: 60_000 });
    expect(out.s.gen).toBe(1);
    expect(out.effects.filter((fx) => fx.k === 'terminate')).toEqual([]);
  });

  it.each<[string, State]>([
    ['while a bus runs', at('running', { gen: 1 })],
    ['during a restart', at('restarting', { gen: 1 })],
  ])('destroyed %s: a check that comes late ends no worker', (_, s) => {
    const { effects } = run(s, [{ k: 'destroyed' }, { k: 'tick', at: 500 }, crash(60_000)]);
    expect(effects.flat().filter((fx) => fx.k === 'terminate')).toEqual([]);
  });
});

describe('safe mode', () => {
  it.each<[string, Partial<State>, number, number]>([
    ['a crash before `ready` counts', { loadCrashes: 1 }, 60_000, 2],
    ['a crash 1,999 ms after it counts', { loadCrashes: 1, readyAt: 1000 }, 2999, 2],
    ['a crash 2,000 ms after it clears the count', { loadCrashes: 1, readyAt: 1000 }, 3000, 0],
  ])('%s', (_, extra, ms, want) => {
    const { s } = step(at('running', extra), crash(ms));
    expect(s.loadCrashes).toBe(want);
  });

  it.each([
    [0, false, 0],
    [1, false, 1],
    [2, true, 0],
  ])('after %i such crashes in a row: %s, and the count is %i', (loadCrashes, safeMode, count) => {
    const { s, effects } = step(at('restarting', { gen: 2, loadCrashes }), { k: 'started' });
    expect(effects[0]).toEqual({ k: 'boot', safeMode, restart: true });
    expect(s.loadCrashes).toBe(count);
  });
});
