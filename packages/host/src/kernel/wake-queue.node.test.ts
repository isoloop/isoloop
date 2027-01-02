// The wake queue as tables (ADR 0001): no worker, page or clock.
import { describe, expect, it } from 'vitest';
import type { IsolateState } from '../supervisor/machine';
import { wakeOrder, wakeStep, type WakeInput, type Wakes } from './wake-queue';

/** An isolate. Two with the same id are two isolates. */
type One = { id: string; state: IsolateState };
type Place = { top: number; left: number };

const empty: Wakes<One> = { queue: [], asked: new Set(), waking: [] };

/** The step with isolates that load as soon as they are started. */
function page(max: number, ids: string, o: { onStart?: (id: string) => void } = {}) {
  const there = new Map<string, One>();
  const places = new Map<string, Place>();
  const started: string[] = [];
  /** Every place read, by round. */
  const asked: string[][] = [];
  let s = empty;
  const feed = (input: WakeInput<One>): void => {
    const out = wakeStep(s, input);
    ({ s } = out);
    for (const fx of out.effects) {
      switch (fx.k) {
        case 'order':
          asked.push(fx.who.map((x) => x.id));
          feed({
            k: 'ordered',
            who: wakeOrder(fx.who.map((who) => ({ who, rect: places.get(who.id) }))),
            room: fx.room,
          });
          break;
        case 'start':
          start(fx.who);
          break;
        case 'next':
          feed({ ...fx, state: now });
          break;
      }
    }
  };
  const start = (x: One, state: IsolateState = 'loading'): void => {
    feed({ k: 'started', who: x });
    x.state = state;
    started.push(x.id);
    o.onStart?.(x.id);
  };
  const now = (x: One) => (there.get(x.id) === x ? x.state : undefined);
  const get = (id: string): One => {
    const x = there.get(id);
    if (!x) throw new Error(`no "${id}"`);
    return x;
  };
  const spawn = (id: string, state: IsolateState = 'suspended'): void => {
    there.set(id, { id, state });
  };
  for (const id of ids) spawn(id);
  return {
    places,
    asked,
    get,
    spawn,
    start,
    stop(id: string): void {
      get(id).state = 'stopped';
      there.delete(id);
    },
    set(id: string, state: IsolateState): void {
      get(id).state = state;
    },
    /** Queues them without a round. */
    queue(names: string): void {
      for (const id of names) feed({ k: 'wake', who: [get(id)] });
    },
    /** One round: the ids it started. */
    round(): string {
      started.length = 0;
      feed({ k: 'pump', state: now, max });
      return started.join('');
    },
    waiting: (): string => s.queue.map((x) => x.id).join(''),
    waking: (): string => s.waking.map((x) => x.id).join(''),
    /** Asked to wake, and neither started nor waiting. */
    left: (): string[] => [...s.asked].filter((x) => !s.queue.includes(x)).map((x) => x.id),
  };
}

describe('the order', () => {
  it('those in view first, top to bottom and left to right; then the others as they were queued', () => {
    const p = page(9, 'ABCDE');
    p.places
      .set('B', { top: 5, left: 9 })
      .set('D', { top: 5, left: 1 })
      .set('E', { top: 1, left: 9 });
    p.queue('CABDE');
    expect(p.round()).toBe('EDBCA');
  });

  it('places are asked for once a round, only with room and with something waiting', () => {
    const p = page(1, 'ABC');
    expect(p.round()).toBe('');
    p.queue('ABC');
    expect(p.round()).toBe('A');
    expect(p.round()).toBe('');
    expect(p.asked).toEqual([['A', 'B', 'C']]);
    p.set('A', 'running');
    p.round();
    expect(p.asked).toEqual([
      ['A', 'B', 'C'],
      ['B', 'C'],
    ]);
  });
});

describe('the limit', () => {
  it('holds over several rounds, and the rest keeps its order', () => {
    const p = page(2, 'ABCDE');
    p.queue('ABCDE');
    expect(p.round()).toBe('AB');
    expect(p.waiting()).toBe('CDE');
    expect(p.waking()).toBe('AB');
    expect(p.round()).toBe('');
    p.set('A', 'running');
    expect(p.round()).toBe('C');
    expect(p.waking()).toBe('BC');
    p.set('B', 'running');
    p.set('C', 'running');
    expect(p.round()).toBe('DE');
    expect(p.waiting()).toBe('');
    expect(p.left()).toEqual([]);
  });

  it.each<[IsolateState, string]>([
    ['loading', ''],
    ['running', 'B'],
    ['blocked', 'B'],
    ['crashed', 'B'],
    ['restarting', 'B'],
    ['failed', 'B'],
    ['suspended', 'B'],
  ])('one started and now %s leaves room for %o', (state, next) => {
    const p = page(1, 'AB');
    p.queue('AB');
    p.round();
    p.set('A', state);
    expect(p.round()).toBe(next);
  });

  it('one that starts another way takes no room', () => {
    const p = page(1, 'AB');
    p.start(p.get('A'));
    p.queue('B');
    expect(p.round()).toBe('B');
  });

  it('one that waits for its old worker counts in its own round, and not in the next', () => {
    const p = page(1, 'ABC', {
      onStart: (id) => {
        if (id === 'A') p.set('A', 'suspended');
      },
    });
    p.queue('ABC');
    expect(p.round()).toBe('A');
    expect(p.round()).toBe('B');
    expect(p.waiting()).toBe('C');
  });

  it('one stopped while it starts makes room, also when its id is used again', () => {
    const p = page(1, 'AB');
    p.queue('AB');
    p.round();
    p.stop('A');
    p.spawn('A', 'loading');
    expect(p.round()).toBe('B');
  });
});

describe('who waits', () => {
  it('one woken twice starts once, and can be woken again after that', () => {
    const p = page(9, 'AB');
    p.queue('ABA');
    expect(p.round()).toBe('AB');
    p.set('A', 'suspended');
    expect(p.round()).toBe('');
    p.queue('A');
    expect(p.round()).toBe('A');
  });

  it('one that starts another way no longer waits, and sleeps on when it sleeps again', () => {
    const p = page(9, 'ABC');
    p.queue('ABC');
    p.start(p.get('B'));
    expect(p.waiting()).toBe('AC');
    p.set('B', 'suspended');
    expect(p.round()).toBe('AC');
    p.queue('B');
    expect(p.round()).toBe('B');
  });

  it.each<IsolateState>(['running', 'loading', 'restarting', 'failed'])(
    'one that is %s when its turn comes is not started',
    (state) => {
      const p = page(9, 'ABC');
      p.queue('ABC');
      p.set('B', state);
      expect(p.round()).toBe('AC');
      expect(p.waiting()).toBe('');
      // Until it starts, waking it again doesn't queue it.
      expect(p.left()).toEqual(['B']);
    },
  );

  it('one stopped while it waits leaves nothing, also for the next isolate with its id', () => {
    const p = page(9, 'ABC');
    p.queue('ABC');
    p.stop('B');
    p.spawn('B');
    expect(p.round()).toBe('AC');
    expect(p.left()).toEqual([]);
    p.queue('B');
    expect(p.round()).toBe('B');
  });
});

/** Runs `act` as `A` starts. */
const during = (max: number, ids: string, act: (p: ReturnType<typeof page>) => void) => {
  const p = page(max, ids, {
    onStart: (id) => {
      if (id === 'A') act(p);
    },
  });
  return p;
};

describe('in the middle of a round', () => {
  it('one that stops once it was picked is forgotten by the next round with room', () => {
    const [a, b]: One[] = [
      { id: 'a', state: 'suspended' },
      { id: 'b', state: 'suspended' },
    ];
    if (!a || !b) throw new Error('two');
    let gone = false;
    const state = (x: One) => (x === a && gone ? undefined : x.state);
    let left = empty;
    const run = (...inputs: WakeInput<One>[]): void => {
      for (const input of inputs) left = wakeStep(left, input).s;
    };
    run({ k: 'wake', who: [a] }, { k: 'pump', state, max: 1 });
    run({ k: 'ordered', who: [a], room: 1 });
    gone = true;
    run({ k: 'next', who: [a], state, room: 1 });
    expect([left.queue, [...left.asked]]).toEqual([[], [a]]);
    run({ k: 'wake', who: [b] }, { k: 'pump', state, max: 1 });
    expect([left.queue, [...left.asked]]).toEqual([[b], [b]]);
  });

  it('one that stops takes no room from the next', () => {
    const p = during(3, 'ABCDE', () => p.stop('B'));
    p.queue('ABCDE');
    expect(p.round()).toBe('ACD');
    expect(p.waiting()).toBe('E');
  });

  it('one that stops when there is no more room is not put back', () => {
    const p = during(1, 'ABCD', () => p.stop('C'));
    p.queue('ABCD');
    expect(p.round()).toBe('A');
    expect(p.waiting()).toBe('BD');
    p.set('A', 'running');
    expect(p.round()).toBe('B');
  });

  it.each([3, 1])(
    'one stopped and spawned again is not started a second time, %i at once',
    (max) => {
      const p = during(max, 'ABC', () => {
        p.stop('B');
        p.spawn('B', 'loading');
      });
      p.queue('ABC');
      expect(p.round()).toBe(max === 3 ? 'AC' : 'A');
      expect(p.waiting()).toBe(max === 3 ? '' : 'C');
    },
  );

  it('one that a listener starts or restarts is not started again', () => {
    const p = during(3, 'ABC', () => {
      p.start(p.get('B'));
      p.set('C', 'restarting');
    });
    p.queue('ABC');
    expect(p.round()).toBe('AB');
    expect(p.waiting()).toBe('');
  });

  it('all the others stop', () => {
    const p = during(3, 'ABC', () => {
      p.stop('B');
      p.stop('C');
    });
    p.queue('ABC');
    expect(p.round()).toBe('A');
    expect(p.waiting()).toBe('');
  });

  it('one already picked is not queued again', () => {
    const p = during(2, 'ABC', () => p.queue('BC'));
    p.queue('ABC');
    expect(p.round()).toBe('AB');
    expect(p.waiting()).toBe('C');
  });

  it('one woken meanwhile waits, ahead of those put back', () => {
    const p = during(1, 'ABCD', () => p.queue('D'));
    p.queue('ABC');
    expect(p.round()).toBe('A');
    expect(p.waiting()).toBe('DBC');
    p.set('A', 'running');
    expect(p.round()).toBe('D');
  });
});

describe('many at once', () => {
  const many = Array.from({ length: 1000 }, (_, i): One => ({ id: `${i}`, state: 'suspended' }));
  const starting: One = { id: 'A', state: 'loading' };
  const s: Wakes<One> = { queue: many, asked: new Set(many), waking: [starting] };

  it('a round without room asks only about those that are starting', () => {
    const asked: One[] = [];
    const state = (x: One): IsolateState => {
      asked.push(x);
      return x.state;
    };
    expect(wakeStep(s, { k: 'pump', state, max: 1 }).effects).toEqual([]);
    expect(asked).toEqual([starting]);
  });

  it('members that all wait already change nothing, and a new one is added after them', () => {
    expect(wakeStep(s, { k: 'wake', who: many }).s).toBe(s);
    const out = wakeStep(s, { k: 'wake', who: [...many.slice(0, 5), starting] }).s;
    expect(out.queue).toEqual([...many, starting]);
    expect(out.asked).toEqual(new Set([...many, starting]));
  });

  it('a start of one that neither waits nor was asked changes nothing', () => {
    expect(wakeStep(s, { k: 'started', who: starting })).toEqual({ s, effects: [] });
    expect(wakeStep(s, { k: 'started', who: starting }).s).toBe(s);
  });

  it('while there is room, nobody is looked up past the one that starts', () => {
    const looked: One[] = [];
    const gone: One = { id: 'gone', state: 'stopped' };
    const state = (x: One): IsolateState | undefined => {
      looked.push(x);
      return x === gone ? undefined : x.state;
    };
    const [a, b, c] = many;
    if (!a || !b || !c) throw new Error('three isolates');
    const who = [gone, a, gone, b, c];
    expect(wakeStep(s, { k: 'next', who, state, room: 2 }).effects).toEqual([
      { k: 'start', who: a },
      { k: 'next', who: [gone, b, c], room: 1 },
    ]);
    expect(looked).toEqual([gone, a]);
  });

  it('without room, each one left is looked up once and goes behind those that wait', () => {
    const looked: One[] = [];
    const gone: One = { id: 'gone', state: 'stopped' };
    const state = (x: One): IsolateState | undefined => {
      looked.push(x);
      return x === gone ? undefined : x.state;
    };
    const rest = ['A', 'B', 'C'].map((id): One => ({ id, state: 'suspended' }));
    const who = [gone, ...rest];
    const out = wakeStep(s, { k: 'next', who, state, room: 0 });
    expect(out.effects).toEqual([]);
    expect(out.s.queue).toEqual([...many, ...rest]);
    expect(looked).toEqual(who);
  });
});

it.each<[string, string, string]>([
  ['asked, and no longer in the queue', 'B', 'AB'],
  ['in the queue, and no longer asked', 'AB', 'B'],
  ['in both', 'AB', 'AB'],
])('one that starts leaves both lists when it is %s', (_, queued, asked) => {
  const all = ['A', 'B'].map((id): One => ({ id, state: 'suspended' }));
  const of = (ids: string): One[] => all.filter((x) => ids.includes(x.id));
  const [a] = all;
  if (!a) throw new Error('one isolate');
  const s: Wakes<One> = { queue: of(queued), asked: new Set(of(asked)), waking: [] };
  const out = wakeStep(s, { k: 'started', who: a });
  expect(out).toEqual({ s: { queue: of('B'), asked: new Set(of('B')), waking: [] }, effects: [] });
});

it('no step changes the state it was given', () => {
  const [a, b, gone]: One[] = [
    { id: 'A', state: 'loading' },
    { id: 'B', state: 'suspended' },
    { id: 'C', state: 'stopped' },
  ];
  if (!a || !b || !gone) throw new Error('three isolates');
  const s: Wakes<One> = { queue: [b, gone], asked: new Set([b, gone]), waking: [a] };
  const before = structuredClone(s);
  const inputs: WakeInput<One>[] = [
    { k: 'wake', who: [a, b] },
    { k: 'started', who: b },
    { k: 'pump', state: (x) => (x === b ? 'suspended' : undefined), max: 1 },
    { k: 'ordered', who: [b], room: 1 },
    { k: 'next', who: [b], state: (x) => x.state, room: 1 },
    { k: 'next', who: [b], state: (x) => x.state, room: 0 },
  ];
  for (const input of inputs) wakeStep(s, input);
  expect(s).toEqual(before);
});
