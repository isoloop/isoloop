// What the kernel makes of what the bus reports, with a stand-in bus and
// stand-in workers: the events, and what the isolates are told.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import list from '../__fixtures__/respond-contracts';
import {
  holdClock,
  holdView,
  standInWorkers,
  type StandInWorker,
} from '../__fixtures__/sleep-workers';
import {
  createKernel,
  type IsolateManifest,
  type Kernel,
  type KernelConfig,
  type KernelEvent,
} from '../index';

const GRACE_MS = 1000;
const BACKOFF_MS = 250;
const kernels: Kernel[] = [];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
});
afterEach(async () => {
  const gone = Promise.all(kernels.splice(0).map((k) => k.destroy()));
  vi.advanceTimersByTime(GRACE_MS);
  await gone;
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

const ROUTE = 'isoloop.route.v1';
const EVENTS = [
  'bus:ready',
  'bus:crash',
  'bus:restart',
  'bus:recovered',
  'bus:durability_degraded',
  'bus:orphaned_topics',
  'bus:seeded',
  'bus:seed_rejected',
  'bus:quota',
  'bus:metrics',
  'bus:failed',
  'isolate:state',
] as const satisfies readonly KernelEvent[];

function setup(config: Partial<KernelConfig> = {}) {
  const workers = standInWorkers();
  const [clock, view] = [holdClock(), holdView()];
  const kernel = createKernel({
    contracts: { url: 'about:blank', list },
    routing: false,
    workers: { isolateBootstrap: 'unused.js', bus: 'bus.js' },
    ...config,
  });
  kernels.push(kernel);
  const events: [string, unknown][] = [];
  for (const e of EVENTS) kernel.on(e, (data) => events.push([e, data]));
  const bus = () => workers.last('isoloop-bus');
  const ready = (more: Record<string, unknown> = {}): void =>
    bus().say('ready', { engine: 'x', storage: 'memory', restored: [], ...more });
  ready();
  const spawn = (id: string, o: Partial<IsolateManifest> = {}): StandInWorker => {
    kernel.spawn({ id, src: 'unused.js', ...o });
    return workers.last(o.pool === undefined ? id : `pool:${o.pool}`);
  };
  const states = () =>
    Object.fromEntries(kernel.isolates().map(({ id, state }) => [id, state] as const));
  const restartBus = (): void => {
    bus().say('error', { fatal: true, message: 'died' });
    vi.advanceTimersByTime(BACKOFF_MS);
  };
  /** The events since the last call, without those of the isolates. */
  const news = () => events.splice(0).filter(([e]) => e !== 'isolate:state');
  return { kernel, workers, bus, ready, events, news, spawn, states, restartBus, clock, view };
}

const visual = (): HTMLElement => {
  const surface = document.createElement('div');
  document.body.append(surface);
  return surface;
};
const asks = { suspend: { whenIdle: { afterMs: 100 } } };
/** Lets every promise that is settled be handled. */
const settle = async (): Promise<void> => {
  // oxlint-disable-next-line no-await-in-loop -- one microtask after the other
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

describe('news from the bus', () => {
  it('each kind is an event, with what the bus says and nothing more', () => {
    const { bus, ready, news } = setup();
    expect(news()).toEqual([['bus:ready', { first: true }]]);
    ready({ quarantined: ['a'], degraded: 'no_opfs', orphaned: { names: ['b'], bytes: 3 } });
    expect(news()).toEqual([
      ['bus:ready', { first: false }],
      ['bus:recovered', { quarantined: ['a'] }],
      ['bus:durability_degraded', { reason: 'no_opfs' }],
      ['bus:orphaned_topics', { names: ['b'], bytes: 3 }],
    ]);
    const issues = [{ message: 'i' }];
    bus().say('seed', { kind: 'seeded', topic: 'a', copied: 2, rejected: 1 });
    bus().say('seed', {
      kind: 'rejected',
      topic: 'a',
      from: 'b',
      offset: 4,
      code: 'invalid',
      issues,
    });
    expect(news()).toEqual([
      ['bus:seeded', { topic: 'a', copied: 2, rejected: 1 }],
      ['bus:seed_rejected', { topic: 'a', from: 'b', offset: 4, code: 'invalid', issues }],
    ]);
  });

  it('a crash, the restart it leads to, and the next bus', () => {
    const { ready, news, restartBus } = setup();
    news();
    restartBus();
    ready();
    expect(news()).toEqual([
      ['bus:crash', { reason: 'error', message: 'died' }],
      ['bus:restart', { restarts: 1 }],
      ['bus:ready', { first: false }],
    ]);
  });
});

/** Metrics with this much of the storage used. */
const use = (usage: number, quota = 100) => ({ subscriptions: [], storage: { usage, quota } });

describe('bus:quota', () => {
  it('comes at 80%, once until the use drops below that again', () => {
    const { bus, news } = setup();
    news();
    const heard = (p: Record<string, unknown>): string[] => {
      bus().say('metrics', p);
      return news().map(([e]) => e);
    };
    // A quota of 0 is one the browser didn't give.
    expect(heard(use(5, 0))).toEqual(['bus:metrics']);
    expect(heard(use(79))).toEqual(['bus:metrics']);
    expect(heard(use(80))).toEqual(['bus:quota', 'bus:metrics']);
    expect(heard(use(100))).toEqual(['bus:metrics']);
    // Metrics that say nothing of storage change nothing.
    expect(heard({ subscriptions: [] })).toEqual(['bus:metrics']);
    expect(heard(use(5, 0))).toEqual(['bus:metrics']);
    expect(heard(use(90))).toEqual(['bus:metrics']);
    expect(heard(use(79))).toEqual(['bus:metrics']);
    expect(heard(use(81))).toEqual(['bus:quota', 'bus:metrics']);
  });

  it('comes after the warning about a topic that loses records', () => {
    const { bus, kernel, spawn } = setup();
    spawn('A', asks);
    const heard: string[] = [];
    vi.spyOn(console, 'warn').mockImplementation((m) => heard.push(String(m)));
    kernel.on('bus:quota', () => heard.push('quota'));
    const subscriptions = [{ consumer: 'A', topic: 'respond.page.v1' }];
    bus().say('metrics', { ...use(90), subscriptions });
    expect(heard).toEqual([expect.stringContaining('"A" can be suspended and reads'), 'quota']);
  });

  it('says how much is used, before the inspector has the metrics; at their own event it has them', () => {
    const { kernel, bus } = setup();
    const inspector = kernel.inspect();
    const heard: unknown[] = [];
    kernel.on('bus:quota', (e) => heard.push(e, inspector.snapshot().bus.metrics));
    kernel.on('bus:metrics', () => heard.push(inspector.snapshot().bus.metrics?.storage));
    bus().say('metrics', use(90));
    const storage = { usage: 90, quota: 100 };
    expect(heard).toEqual([storage, undefined, storage]);
  });
});

describe('contracts that fail to load', () => {
  it('fail every isolate, asleep or not, after the event, and spawn takes no more', async () => {
    const { kernel, bus, events, spawn, states, clock } = setup();
    const a = spawn('A', asks);
    a.ready();
    a.beat(1000);
    clock.check();
    spawn('B').ready();
    spawn('C');
    await settle();
    expect(states()).toEqual({ A: 'suspended', B: 'running', C: 'loading' });
    const why: string[] = [];
    kernel.on('isolate:failed', (e) => why.push(`${e.id} ${e.reason}: ${e.message}`));
    events.splice(0);
    bus().say('error', { fatal: true, code: 'contracts_failed', message: 'broken' });
    expect(events[0]).toEqual(['bus:failed', { code: 'contracts_failed', message: 'broken' }]);
    const text = 'bus_failed: bus: contracts_failed: broken';
    expect(why).toEqual([`A ${text}`, `B ${text}`, `C ${text}`]);
    expect(() => spawn('D')).toThrow('"D": the bus failed to load its contracts');
    expect(Object.keys(states())).toEqual(['A', 'B', 'C']);
  });

  it('a listener that hears of the first failure can spawn nothing, and one it stops is left alone', () => {
    const { kernel, bus, spawn, states } = setup();
    spawn('A').ready();
    let reads = 0;
    kernel.spawn({
      get id() {
        reads++;
        return 'B';
      },
      src: 'unused.js',
    });
    kernel.on('isolate:failed', () => {
      expect(() => spawn('C')).toThrow('the bus failed to load its contracts');
      void kernel.stop('B');
      reads = 0;
    });
    const threw = vi.spyOn(console, 'error').mockImplementation(() => {});
    bus().say('error', { fatal: true, code: 'contracts_failed', message: 'broken' });
    expect(threw).not.toHaveBeenCalled();
    expect(states()).toEqual({ A: 'failed' });
    expect(reads).toBe(0);
  });

  it('is not what a bus past its restart limit means: isolates run on, and new ones start', () => {
    const { bus, news, spawn, states } = setup({ supervisor: { maxRestarts: 0 } });
    spawn('A').ready();
    bus().say('error', { fatal: true, message: 'died' });
    expect(news().map(([e]) => e)).toEqual(['bus:ready', 'bus:crash', 'bus:failed']);
    spawn('B');
    expect(states()).toEqual({ A: 'running', B: 'loading' });
  });

  it('nor is a bus worker that never starts, inside createKernel', () => {
    const workers = standInWorkers();
    workers.refused.add('isoloop-bus');
    const kernel = createKernel({
      contracts: { url: 'about:blank', list },
      routing: false,
      workers: { isolateBootstrap: 'unused.js', bus: 'bus.js' },
      supervisor: { maxRestarts: 0 },
    });
    kernels.push(kernel);
    const { events } = kernel.inspect().snapshot();
    expect(events.map((e) => e.event)).toEqual(['bus:crash', 'bus:failed']);
    kernel.spawn({ id: 'A', src: 'unused.js' });
    expect(kernel.isolates()).toMatchObject([{ id: 'A', state: 'loading' }]);
  });
});

describe('a record for a sleeping isolate', () => {
  it('wakes a headless one, with its pool, and never a visual one or a name nobody has', async () => {
    const { bus, spawn, states, clock, view } = setup();
    const surface = visual();
    const all = [
      spawn('H', asks),
      spawn('V', { ...asks, surface }),
      spawn('P', { ...asks, pool: 'p' }),
    ];
    spawn('Q', { ...asks, pool: 'p' });
    view.show('V', false);
    clock.forward(100);
    for (const w of all.slice(0, 2)) {
      w.ready();
      w.beat(1000);
    }
    const pool = all[2];
    const idle = { sinceDeliveryMs: 1000, inFlight: 0, holds: [] };
    for (const isolate of ['P', 'Q'])
      pool?.dispatchEvent(
        new MessageEvent('message', {
          data: { v: 1, t: 'ready', isolate, p: { renderFmt: 'none' } },
        }),
      );
    pool?.say('beat', { lagMs: 0, idle, members: { P: idle, Q: idle } });
    clock.check();
    await settle();
    vi.advanceTimersByTime(GRACE_MS);
    const asleep = { H: 'suspended', V: 'suspended', P: 'suspended', Q: 'suspended' };
    expect(states()).toEqual(asleep);
    for (const isolateId of ['V', 'nobody']) bus().say('wake', { isolateId, topic: 'x' });
    expect(states()).toEqual(asleep);
    bus().say('wake', { isolateId: 'H', topic: 'x' });
    expect(states()).toEqual({ ...asleep, H: 'loading' });
    bus().say('wake', { isolateId: 'Q', topic: 'x' });
    expect(states()).toEqual({ ...asleep, H: 'loading', P: 'loading', Q: 'loading' });
  });
});

describe('a new bus', () => {
  it('is sent the route again, though it is the same; the first one gets it once', () => {
    const { bus, ready, restartBus } = setup({ routing: true });
    const routes = () =>
      bus().got.filter((m) => m.t === 'publish' && JSON.stringify(m.p).includes(ROUTE)).length;
    expect(routes()).toBe(1);
    restartBus();
    const before = routes();
    ready();
    expect(routes()).toBe(before + 1);
  });

  it('gets the route before the sleeping ones wake', async () => {
    const { bus, workers, ready, spawn, restartBus, clock, states } = setup({ routing: true });
    const a = spawn('A', asks);
    a.ready();
    a.beat(1000);
    clock.check();
    await settle();
    expect(states()).toEqual({ A: 'suspended' });
    restartBus();
    const next = bus();
    const real = next.postMessage.bind(next);
    const atRoute: (string | undefined)[] = [];
    vi.spyOn(next, 'postMessage').mockImplementation((m) => {
      real(m);
      if (JSON.stringify(next.got.at(-1)?.p).includes(ROUTE)) atRoute.push(states()['A']);
    });
    ready();
    expect(atRoute).toContain('suspended');
    expect(atRoute).not.toContain('loading');
    expect(workers.last('A')).not.toBe(a);
  });

  it('is told nothing of an isolate that still waits for the last worker with its id', () => {
    const { kernel, bus, spawn, ready, restartBus } = setup();
    const errors: string[] = [];
    const onError = (e: ErrorEvent): void => {
      errors.push(e.message);
      e.preventDefault();
    };
    window.addEventListener('error', onError);
    spawn('A').ready();
    const b = spawn('B');
    b.ready();
    // In one task, so the last worker's `bye` hasn't come yet.
    void kernel.stop('A');
    spawn('A');
    restartBus();
    ready();
    window.removeEventListener('error', onError);
    expect(errors).toEqual([]);
    const attached = bus().got.filter((m) => m.t === 'attach');
    expect(attached.map((m) => m.p['isolateId'])).toEqual(['B']);
    // The one after it still gets its port.
    expect(b.got.map((m) => m.t)).toEqual(['init', 'reattach']);
  });

  it('wakes the sleeping headless ones once it is ready, not the visual ones', async () => {
    const { ready, spawn, states, restartBus, clock, view } = setup();
    const [h, v] = [spawn('H', asks), spawn('V', { ...asks, surface: visual() })];
    view.show('V', false);
    clock.forward(100);
    for (const w of [h, v]) {
      w.ready();
      w.beat(1000);
    }
    clock.check();
    await settle();
    expect(states()).toEqual({ H: 'suspended', V: 'suspended' });
    restartBus();
    expect(states()).toEqual({ H: 'suspended', V: 'suspended' });
    ready();
    expect(states()).toEqual({ H: 'loading', V: 'suspended' });
  });

  it('gets each running isolate again, with its grants, and the isolate a new port', () => {
    const { bus, spawn, restartBus } = setup();
    const grants = { publish: ['a.*'], subscribe: ['b.*'] };
    const [a, b] = [spawn('A', { grants }), spawn('B')];
    restartBus();
    const attached = bus()
      .got.filter((m) => m.t === 'attach')
      .map(({ p: { port, ...rest } }) => [port instanceof MessagePort, rest]);
    expect(attached).toEqual([
      [true, expect.objectContaining({ isolateId: 'A', grants, reattach: true })],
      [
        true,
        expect.objectContaining({
          isolateId: 'B',
          grants: { publish: [], subscribe: [] },
          reattach: true,
        }),
      ],
    ]);
    for (const w of [a, b]) {
      expect(w.got.map((m) => m.t)).toEqual(['init', 'reattach']);
      expect(w.got.at(-1)?.p['busPort']).toBeInstanceOf(MessagePort);
    }
  });

  it('restarts an isolate that asks for it instead, but not once the bus is down for good', () => {
    const asked = { bus: { onReset: 'restart' } } as const;
    const { spawn, states, restartBus } = setup();
    const a = spawn('A', asked);
    a.ready();
    spawn('B').ready();
    restartBus();
    expect(states()).toEqual({ A: 'restarting', B: 'running' });
    expect(a.got.map((m) => m.t)).not.toContain('reattach');
    const other = setup({ supervisor: { maxRestarts: 0 } });
    const c = other.spawn('C', asked);
    c.ready();
    other.bus().say('error', { fatal: true, message: 'died' });
    expect(other.states()).toEqual({ C: 'running' });
    expect(c.got.map((m) => m.t)).toContain('reattach');
  });
});

/** How often the page is warned when `consumer` reads `topic` and the URL changes. */
const warned = (consumer: string, topic: string, dev = true, left = false): number => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  warn.mockClear();
  const { kernel, bus } = setup({ routing: true, basePath: '/elsewhere/', dev });
  bus().say('metrics', { subscriptions: [{ consumer, topic }] });
  if (left) bus().say('metrics', { subscriptions: [] });
  history.replaceState({ n: Math.random() }, '');
  kernel.syncRoute();
  return warn.mock.calls.filter(([m]) => String(m).includes('is outside basePath')).length;
};

describe('the warning about a URL outside basePath', () => {
  afterEach(() => history.replaceState(null, ''));

  it('comes in dev when an isolate reads the route, not for the host or another topic', () => {
    expect(warned('A', ROUTE)).toBe(1);
    expect(warned('isoloop:1', ROUTE)).toBe(0);
    expect(warned('A', 'count.v1')).toBe(0);
    expect(warned('A', ROUTE, false)).toBe(0);
    // It no longer reads it.
    expect(warned('A', ROUTE, true, true)).toBe(0);
  });
});
