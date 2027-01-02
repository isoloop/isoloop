// When an isolate may sleep, and in which order sleeping ones start again,
// decided one supervision check at a time with stand-in workers (ADR 0001).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import list from '../__fixtures__/contracts';
import { holdClock, standInWorkers } from '../../test/sleep-workers';
import { createKernel, type IsolateManifest, type Kernel, type KernelConfig } from '../index';

const kernels: Kernel[] = [];
/** Surfaces the kernel watches for coming into view. */
const watched = new Set<string>();
let disconnected = false;
let tell: (entries: { target: Element; isIntersecting: boolean }[]) => void;
const surfaces = new Map<string, Element>();
/** Where each surface is, as `[top, left]`, and which were asked. */
const places = new Map<string, [number, number]>();
const asked: string[] = [];
const nameOf = (el: Element): string =>
  (el instanceof HTMLElement ? el.dataset['isolateId'] : undefined) ?? '';

beforeEach(() => {
  watched.clear();
  surfaces.clear();
  places.clear();
  asked.length = 0;
  disconnected = false;
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(fn: typeof tell) {
        tell = fn;
      }
      observe(el: Element): void {
        watched.add(nameOf(el));
        surfaces.set(nameOf(el), el);
      }
      unobserve(el: Element): void {
        watched.delete(nameOf(el));
      }
      disconnect(): void {
        disconnected = true;
      }
    },
  );
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    asked.push(nameOf(this));
    const [top, left] = places.get(nameOf(this)) ?? [0, 0];
    return new DOMRect(left, top, 10, 10);
  });
});
afterEach(async () => {
  await Promise.all(kernels.splice(0).map((k) => k.destroy()));
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

const IDLE_MS = 1000;

function setup(config: Partial<KernelConfig> = {}) {
  const workers = standInWorkers();
  const clock = holdClock();
  const kernel = createKernel({
    workers: { isolateBootstrap: 'unused.js' },
    routing: false,
    ...config,
  });
  kernels.push(kernel);
  const loading: string[] = [];
  kernel.on('isolate:state', (e) => {
    if (e.state === 'loading') loading.push(e.id);
  });
  const spawn = (id: string, o: Partial<IsolateManifest> = {}) => {
    kernel.spawn({ id, src: 'unused.js', suspend: { whenIdle: { afterMs: IDLE_MS } }, ...o });
    workers.last(id).ready();
  };
  const visual = (id: string, o: Partial<IsolateManifest> = {}) => {
    const surface = document.createElement('div');
    document.body.append(surface);
    spawn(id, { surface, ...o });
  };
  const state = (id: string) => kernel.isolates().find((s) => s.id === id)?.state;
  /** `ms` later the isolates report that nothing came for a long time, and the check runs. */
  const later = (ms: number, ...ids: string[]) => {
    clock.forward(ms);
    for (const id of ids) workers.last(id).beat(3_600_000);
    clock.check();
    return ids.map(state);
  };
  const gone = () => vi.waitFor(() => expect(kernel.debug.workers().live).toBe(0));
  return { kernel, workers, loading, spawn, visual, state, later, gone, ...clock };
}

const show = (id: string, isIntersecting: boolean): void => {
  const target = surfaces.get(id);
  if (!target) throw new Error(`"${id}" isn't watched`);
  tell([{ target, isIntersecting }]);
};
const page = (hidden: boolean): void => {
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(hidden);
  document.dispatchEvent(new Event('visibilitychange'));
};

describe('when an isolate goes to sleep', () => {
  it('not while a call of its is unanswered', () => {
    const { workers, spawn, state, check } = setup();
    spawn('A');
    const beat = (inFlight: number) =>
      workers
        .last('A')
        .say('beat', { lagMs: 0, idle: { sinceDeliveryMs: IDLE_MS, inFlight, holds: [] } });
    beat(1);
    check();
    expect(state('A')).toBe('running');
    beat(0);
    check();
    expect(state('A')).toBe('suspended');
  });

  it('a surface: `afterMs` after it was last in view', () => {
    const { visual, later } = setup();
    visual('A');
    // Not reported yet, it counts as in view.
    expect(later(IDLE_MS, 'A')).toEqual(['running']);
    show('A', true);
    expect(later(IDLE_MS, 'A')).toEqual(['running']);
    show('A', false);
    expect(later(IDLE_MS - 1, 'A')).toEqual(['running']);
    // Still out of view: the time counts on.
    show('A', false);
    expect(later(1, 'A')).toEqual(['suspended']);
  });

  it('a hidden page: `afterMs` after it was hidden, or after the surface left the view before that', async () => {
    const { visual, later, loading, gone } = setup();
    visual('in view');
    visual('out of view');
    show('out of view', false);
    expect(later(400, 'in view', 'out of view')).toEqual(['running', 'running']);
    page(true);
    expect(later(600, 'in view', 'out of view')).toEqual(['running', 'suspended']);
    expect(later(399, 'in view')).toEqual(['running']);
    expect(later(1, 'in view')).toEqual(['suspended']);
    await gone();
    loading.length = 0;
    page(false);
    expect(loading).toEqual(['in view']);
  });

  it('not while it is blocked', () => {
    const { visual, workers, state, forward, check } = setup();
    visual('A', { suspend: { whenIdle: { afterMs: 100 } } });
    workers.last('A').beat(3_600_000);
    for (let i = 0; i < 100 && state('A') === 'running'; i++) {
      forward(50);
      check();
    }
    expect(state('A')).toBe('blocked');
    show('A', false);
    for (let i = 0; i < 3; i++) {
      forward(50);
      check();
    }
    expect(state('A')).toBe('blocked');
  });

  it("`'when-idle'` is a minute", () => {
    const { workers, spawn, state, check } = setup();
    spawn('A', { suspend: 'when-idle' });
    workers.last('A').beat(59_999);
    check();
    expect(state('A')).toBe('running');
    workers.last('A').beat(60_000);
    check();
    expect(state('A')).toBe('suspended');
  });
});

describe('which sleeping isolates start next', () => {
  it('surfaces in view by their place, then the others as they came; places are read once there is room', async () => {
    const { kernel, workers, visual, spawn, later, loading, gone, check } = setup({
      suspend: { maxConcurrentWakes: 2 },
    });
    const seen = ['low', 'high right', 'high left'];
    for (const id of [...seen, 'unseen']) {
      visual(id);
      show(id, false);
    }
    for (const id of ['A', 'B', 'headless']) spawn(id);
    const all = [...seen, 'unseen', 'A', 'B', 'headless'];
    expect(new Set(later(IDLE_MS, ...all))).toEqual(new Set(['suspended']));
    await gone();
    places.set('low', [300, 0]).set('high right', [100, 50]).set('high left', [100, 0]);
    places.set('unseen', [0, 0]);
    asked.length = 0;
    loading.length = 0;
    void kernel.resume('A');
    void kernel.resume('B');
    void kernel.resume('headless');
    void kernel.resume('unseen');
    for (const id of seen) show(id, true);
    check();
    check();
    expect(loading).toEqual(['A', 'B']);
    expect(asked).toEqual([]);
    const next = (id: string): string[] => {
      loading.length = 0;
      asked.length = 0;
      workers.last(id).ready();
      check();
      return [...loading];
    };
    expect(next('A')).toEqual(['high left']);
    expect(asked).toHaveLength(3);
    expect(new Set(asked)).toEqual(new Set(seen));
    expect(next('B')).toEqual(['high right']);
    expect(next('high left')).toEqual(['low']);
    expect(next('low')).toEqual(['headless']);
    expect(asked).toEqual([]);
    expect(next('headless')).toEqual(['unseen']);
  });

  it('a pool member that ran while the rest slept wakes with them the next time', async () => {
    const { kernel, workers, state, loading, gone, forward, check } = setup();
    kernel.spawn({ id: 'A', src: 'unused.js', pool: 'p', suspend: { whenIdle: { afterMs: 1 } } });
    kernel.spawn({ id: 'B', src: 'unused.js', pool: 'p', suspend: { whenIdle: { afterMs: 1 } } });
    const pool = () => workers.last('pool:p');
    const sleep = async () => {
      pool().ready();
      const idle = { sinceDeliveryMs: 3_600_000, inFlight: 0, holds: [] };
      pool().say('beat', { lagMs: 0, members: { A: idle, B: idle } });
      forward(1);
      check();
      expect([state('A'), state('B')]).toEqual(['suspended', 'suspended']);
      await gone();
    };
    await sleep();
    void kernel.restart('B');
    await vi.waitFor(() => expect(state('B')).toBe('loading'));
    pool().ready();
    expect([state('A'), state('B')]).toEqual(['suspended', 'running']);
    void kernel.resume('A');
    await sleep();
    loading.length = 0;
    void kernel.resume('A');
    expect(loading).toEqual(['A', 'B']);
  });

  it('one asked for twice starts once', async () => {
    const { kernel, workers, spawn, later, loading, gone, check } = setup({
      suspend: { maxConcurrentWakes: 2 },
    });
    const all = ['A', 'B', 'C'];
    for (const id of all) spawn(id);
    later(IDLE_MS, ...all);
    await gone();
    loading.length = 0;
    for (const id of [...all, 'C']) void kernel.resume(id);
    workers.last('A').ready();
    workers.last('B').ready();
    check();
    expect(loading).toEqual(['A', 'B', 'C']);
    // The worker it slept from, and one more.
    expect(workers.made.filter((w) => w.name === 'C')).toHaveLength(2);
  });

  it('one that a listener stops while another starts takes no place from the next', async () => {
    const { kernel, workers, spawn, later, loading, gone, check } = setup({
      suspend: { maxConcurrentWakes: 2 },
    });
    const all = ['A', 'B', 'C', 'D', 'E'];
    for (const id of all) spawn(id);
    later(IDLE_MS, ...all);
    await gone();
    for (const id of all) void kernel.resume(id);
    workers.last('A').ready();
    workers.last('B').ready();
    kernel.on('isolate:state', (e) => {
      if (e.id === 'C' && e.state === 'loading') void kernel.stop('D');
    });
    loading.length = 0;
    check();
    expect(loading).toEqual(['C', 'E']);
  });

  it.each([2, 3])(
    'one that a listener stops and spawns again while another starts gets one worker, %i at once',
    async (maxConcurrentWakes) => {
      const { kernel, workers, spawn, later, loading, gone, state, check } = setup({
        suspend: { maxConcurrentWakes },
      });
      const first = ['X', 'Y', 'Z'].slice(0, maxConcurrentWakes);
      const all = [...first, 'A', 'B'];
      for (const id of all) spawn(id);
      later(IDLE_MS, ...all);
      await gone();
      const made = workers.made.length;
      for (const id of all) void kernel.resume(id);
      for (const id of first) workers.last(id).ready();
      kernel.on('isolate:state', (e) => {
        if (e.id !== 'A' || e.state !== 'loading') return;
        void kernel.stop('B');
        kernel.spawn({ id: 'B', src: 'unused.js' });
      });
      loading.length = 0;
      // A and B start in this one check.
      check();
      expect(loading).toEqual(['A', 'B']);
      expect(state('B')).toBe('loading');
      expect(workers.made.slice(made).map((w) => w.name)).toEqual(all);
      await kernel.destroy();
      expect(workers.made.every((w) => w.ended)).toBe(true);
    },
  );

  it('one stopped while it waits leaves nothing for the next isolate of that name', async () => {
    const { kernel, workers, spawn, later, loading, gone, state, check } = setup({
      suspend: { maxConcurrentWakes: 1 },
    });
    for (const id of ['A', 'B']) spawn(id);
    later(IDLE_MS, 'A', 'B');
    await gone();
    void kernel.resume('A');
    void kernel.resume('B');
    await kernel.stop('B');
    spawn('B');
    expect(later(IDLE_MS, 'B')).toEqual(['suspended']);
    await vi.waitFor(() => expect(kernel.debug.workers().live).toBe(1));
    loading.length = 0;
    workers.last('A').ready();
    check();
    expect(state('B')).toBe('suspended');
    expect(loading).toEqual([]);
  });

  it('one stopped while it starts makes room, also when its name is used again', async () => {
    const { kernel, spawn, later, gone, state } = setup({ suspend: { maxConcurrentWakes: 1 } });
    for (const id of ['A', 'B']) spawn(id);
    later(IDLE_MS, 'A', 'B');
    await gone();
    void kernel.resume('A');
    await kernel.stop('A');
    await gone();
    kernel.spawn({ id: 'A', src: 'unused.js' });
    expect(state('A')).toBe('loading');
    void kernel.resume('B');
    expect(state('B')).toBe('loading');
  });
});

it('only surfaces that may sleep are watched, until they stop or the kernel is destroyed', async () => {
  const { kernel, visual } = setup();
  visual('sleeps');
  visual('sleeps too');
  visual('never', { suspend: 'never' });
  expect([...watched]).toEqual(['sleeps', 'sleeps too']);
  await kernel.stop('sleeps');
  expect([...watched]).toEqual(['sleeps too']);
  await kernel.destroy();
  expect(disconnected).toBe(true);
});

it('warns once per isolate and topic when one that may sleep reads a topic that can drop records', () => {
  const [first, ...rest] = list.topics;
  if (!first) throw new Error('no topics');
  const timed = { ...first, name: 'timed.v1', retention: { kind: 'time', ms: 1000 } } as const;
  const topics = [first, ...rest, timed];
  const { workers, spawn } = setup({
    contracts: {
      url: 'about:blank',
      list: { ...list, topics },
    },
    workers: { isolateBootstrap: 'unused.js', bus: 'unused.js' },
  });
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  spawn('A');
  spawn('B');
  spawn('never', { suspend: 'never' });
  const subscriptions = [
    ...['A', 'B', 'never'].map((consumer) => ({ consumer, topic: 'count.v1' })),
    { consumer: 'A', topic: 'timed.v1' },
    { consumer: 'A', topic: 'notes.v1' },
  ];
  for (let i = 0; i < 2; i++) workers.last('isoloop-bus').say('metrics', { subscriptions });
  expect(warn.mock.calls.map(([m]) => String(m).split(':')[0])).toEqual([
    '[isoloop] "A" can be suspended and reads count.v1 (last-n retention)',
    '[isoloop] "B" can be suspended and reads count.v1 (last-n retention)',
    '[isoloop] "A" can be suspended and reads timed.v1 (time retention)',
  ]);
});
