// How the kernel starts, ends and restarts an isolate's worker, with stand-in
// workers and a stand-in bus: what each is sent, when, and what is left.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import list, { told as topic } from '../__fixtures__/respond-contracts';
import {
  holdClock,
  holdView,
  standInWorkers,
  type StandInWorker,
} from '../__fixtures__/sleep-workers';
import { createKernel, type IsolateManifest, type Kernel, type KernelConfig } from '../index';

const GRACE_MS = 1000;
const isolateBootstrap = 'unused.js';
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

function setup({ workers: more, ...config }: Partial<KernelConfig> = {}) {
  const workers = standInWorkers();
  const [clock, view] = [holdClock(), holdView()];
  const kernel = createKernel({
    contracts: { url: 'about:blank', list },
    routing: false,
    ...config,
    workers: { isolateBootstrap, bus: 'bus.js', ...more },
  });
  kernels.push(kernel);
  const bus = workers.last('isoloop-bus');
  bus.say('ready', { engine: 'x', storage: 'memory', restored: [] });
  const events: string[] = [];
  kernel.on('isolate:state', (e) => events.push(`${e.id} ${e.prev}>${e.state}`));
  kernel.on('isolate:crash', (e) => events.push(`${e.id} ${e.reason}: ${e.message}`));
  const spawn = (id: string, o: Partial<IsolateManifest> = {}): StandInWorker => {
    kernel.spawn({ id, src: 'unused.js', ...o });
    return workers.last(o.pool === undefined ? id : `pool:${o.pool}`);
  };
  const of = (id: string) => kernel.isolates().find((s) => s.id === id);
  /** What the bus was told of one isolate's connection. */
  const told = (id: string, ...types: string[]) =>
    bus.got
      .filter((m) => types.includes(m.t) && m.p['isolateId'] === id)
      .map(({ t, p }) => [t, Object.fromEntries(Object.entries(p).filter(([k]) => k !== 'port'))]);
  /** The isolate has had nothing to do, and goes to sleep. */
  const sleep = (id: string, w: StandInWorker): void => {
    w.ready();
    w.beat(3_600_000);
    clock.check();
    expect(of(id)?.state).toBe('suspended');
  };
  return { kernel, workers, bus, events, spawn, of, told, sleep, clock, view };
}

/** An isolate and a config that note each field the kernel reads. */
function reads() {
  const log: string[] = [];
  const noted = <T extends object>(name: string, o: T): T =>
    new Proxy(o, {
      get(target, key, self): unknown {
        log.push(`${name}.${String(key)}`);
        return Reflect.get(target, key, self);
      },
    });
  standInWorkers();
  const kernel = createKernel(
    noted('config', {
      workers: noted('workers', { isolateBootstrap }),
      routing: false,
      dev: true,
      heartbeat: { everyMs: 70 },
    }),
  );
  kernels.push(kernel);
  kernel.spawn(noted('manifest', { id: 'A', src: 'unused.js', pool: 'p', config: { n: 1 } }));
  return { kernel, log };
}

/** The isolate's end of its inspector's port. */
const portOf = (w: StandInWorker): MessagePort => {
  const port = w.got.find((m) => m.t === 'inspect')?.p['port'];
  if (!(port instanceof MessagePort)) throw new Error('no inspector');
  return port;
};
const inits = (w: StandInWorker) => w.got.filter((m) => m.t === 'init').map((m) => m.p);
/** The worker takes its time to shut down: it says `bye` only when the test does. */
const slow = (w: StandInWorker) => {
  const real = w.say.bind(w);
  let held = false;
  vi.spyOn(w, 'say').mockImplementation((t, p) => {
    if (t === 'bye' && !held) held = true;
    else real(t, p);
  });
  return () => real('bye');
};
const asks = { suspend: { whenIdle: { afterMs: 100 } } };
/** Lets every promise that is settled be handled. */
const settle = async (): Promise<void> => {
  // oxlint-disable-next-line no-await-in-loop -- one microtask after the other
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

describe('what a worker is started with', () => {
  it('everything the manifest and the config say', () => {
    const { spawn } = setup({
      dev: true,
      heartbeat: { everyMs: 70 },
      bus: { commitIntervalMs: 30 },
    });
    const grants = { publish: ['a.*'], subscribe: ['b.*'] };
    const surface = document.createElement('div');
    document.body.append(surface);
    const [visual] = inits(spawn('V', { surface, grants, config: { n: 1 } }));
    expect(visual).toMatchObject({
      isolateId: 'V',
      renderFmt: 'isoloop-dom@1',
      config: { n: 1 },
      grants,
      heartbeatMs: 70,
      commitIntervalMs: 30,
      dev: true,
    });
    expect(visual?.['busPort']).toBeInstanceOf(MessagePort);
    for (const key of ['wake', 'token', 'source']) expect(visual).not.toHaveProperty(key);
  });

  it('the defaults where they say nothing', () => {
    const w = setup().spawn('H');
    const [headless] = inits(w);
    expect(headless).toMatchObject({
      renderFmt: 'none',
      config: null,
      grants: { publish: [], subscribe: [] },
      heartbeatMs: 100,
      commitIntervalMs: 100,
    });
    expect(headless).not.toHaveProperty('dev');
    // And no inspector, which takes a grant.
    expect(w.got.map((m) => m.t)).toEqual(['init']);
  });

  it('a port of its own on a kernel without a bus', () => {
    standInWorkers();
    const kernel = createKernel({ workers: { isolateBootstrap }, routing: false });
    kernels.push(kernel);
    kernel.spawn({ id: 'A', src: 'unused.js' });
    expect(kernel.isolates()).toMatchObject([{ id: 'A', state: 'loading' }]);
  });

  it('`wake` only when it wakes from sleep, not when it restarts', async () => {
    const { kernel, workers, spawn, sleep } = setup();
    const first = spawn('A', asks);
    sleep('A', first);
    await settle();
    void kernel.resume('A');
    const woken = workers.last('A');
    expect(woken).not.toBe(first);
    expect(inits(woken)).toMatchObject([{ wake: true }]);
    void kernel.restart('A');
    vi.advanceTimersByTime(0);
    const again = workers.last('A');
    expect(again).not.toBe(woken);
    expect(inits(again)[0]).not.toHaveProperty('wake');
  });
});

describe('in which order things are read, told and kept', () => {
  it('the bus worker beats, and the host commits what it read, as often as the config says', async () => {
    const { kernel, bus } = setup({ heartbeat: { everyMs: 70 }, bus: { commitIntervalMs: 30 } });
    expect(bus.got[0]).toMatchObject({ t: 'boot', p: { heartbeatMs: 70 } });
    const waits = vi.spyOn(globalThis, 'setTimeout');
    await new Promise<void>((heard) => {
      kernel.subscribe(topic, () => heard());
      const port = bus.got.at(-1)?.p['port'];
      if (!(port instanceof MessagePort)) throw new Error('no connection');
      const record = { topic: topic.name, offset: 0, ts: 1, epoch: 1, value: 1, producer: 'x' };
      const p = { topic: topic.name, records: [record], seq: 1 };
      port.postMessage({ v: 1, t: 'deliver', p });
    });
    await settle();
    expect(waits.mock.calls.map(([, ms]) => ms)).toEqual([30]);
  });

  it('a restart reads the manifest and the config as it always did', () => {
    const { kernel, log } = reads();
    void kernel.restart('A');
    log.splice(0);
    vi.advanceTimersByTime(0);
    const [id, surface, pool] = ['manifest.id', 'manifest.surface', 'manifest.pool'];
    // For the last worker with its id, then the surface, the token and the bus.
    const before = [id, surface, 'manifest.grants', pool, pool, pool];
    const worker = ['config.workers', 'workers.isolateBootstrap', id, 'manifest.src'];
    const more = ['manifest.config', surface, pool, pool, 'config.dev', 'manifest.src'];
    // And the id for the event.
    expect(log).toEqual([...before, ...worker, ...more, id]);
  });

  it('one that shuts down is listed before its worker is told: a start from there waits', async () => {
    const { kernel, workers, spawn, sleep } = setup();
    const first = spawn('A', asks);
    const real = first.postMessage.bind(first);
    let made = 0;
    vi.spyOn(first, 'postMessage').mockImplementation((m) => {
      real(m);
      if (first.got.at(-1)?.t !== 'shutdown') return;
      void kernel.resume('A');
      made = workers.made.length;
    });
    const before = workers.made.length;
    sleep('A', first);
    expect(made).toBe(before);
    expect(workers.last('A')).toBe(first);
    await settle();
    expect(first.ended).toBe(true);
    expect(workers.last('A')).not.toBe(first);
  });

  it('one that cannot start leaves the bus before the idle ones go to sleep', () => {
    const { workers, bus, spawn, of } = setup();
    const idle = spawn('I', { suspend: { whenIdle: { afterMs: 100 } } });
    idle.ready();
    idle.beat(1000);
    const order: string[] = [];
    for (const w of [idle, bus]) {
      const real = w.postMessage.bind(w);
      vi.spyOn(w, 'postMessage').mockImplementation((m) => {
        real(m);
        order.push(`${w.name} ${w.got.at(-1)?.t}`);
      });
    }
    workers.refused.add('A');
    expect(() => spawn('A')).toThrow('no worker "A"');
    expect(of('I')?.state).toBe('suspended');
    expect(order).toEqual(['isoloop-bus attach', 'isoloop-bus detach', 'I shutdown']);
  });
});

describe("a pool member's token", () => {
  it('is new at each start, the same for its worker and the bus, and kept when the bus restarts', () => {
    const { kernel, workers, bus, spawn, told } = setup();
    const w = spawn('A', { pool: 'p' });
    spawn('B', { pool: 'p' });
    const tokens = () => inits(w).map((p) => p['token']);
    expect(new Set(tokens()).size).toBe(2);
    void kernel.restart('A');
    vi.advanceTimersByTime(0);
    expect(new Set(tokens()).size).toBe(3);
    const [first, ofB, last] = tokens();
    expect(told('A', 'attach')).toMatchObject([
      ['attach', { pool: 'p', token: first }],
      ['attach', { pool: 'p', token: last }],
    ]);
    kernel.debug.crashBus();
    bus.say('error', { fatal: true, message: 'gone' });
    vi.advanceTimersByTime(5000);
    const next = workers.last('isoloop-bus');
    expect(next).not.toBe(bus);
    next.say('ready', { engine: 'x', storage: 'memory', restored: [] });
    const again = next.got.filter((m) => m.t === 'attach' && m.p['pool'] === 'p');
    expect(again.map((m) => m.p['token'])).toEqual(expect.arrayContaining([last, ofB]));
  });
});

describe('a worker that fails', () => {
  it('crashes its isolate with what the browser says, and the page hears no error', () => {
    const { spawn, events } = setup();
    const a = spawn('A');
    const error = Object.assign(new Event('error', { cancelable: true }), { message: 'boom' });
    a.dispatchEvent(error);
    expect(error.defaultPrevented).toBe(true);
    spawn('B').dispatchEvent(new Event('error', { cancelable: true }));
    spawn('C').dispatchEvent(new MessageEvent('messageerror'));
    expect(events.filter((e) => e.includes(': '))).toEqual([
      'A worker_error: boom',
      'B worker_error: Unknown error',
      'C worker_error: A message from the isolate could not be deserialised',
    ]);
  });

  it('is of no interest once the isolate has another', () => {
    const { kernel, workers, spawn, of } = setup();
    const old = spawn('A');
    void kernel.restart('A');
    vi.advanceTimersByTime(0);
    expect(workers.last('A')).not.toBe(old);
    const before = of('A');
    old.dispatchEvent(new Event('error', { cancelable: true }));
    old.dispatchEvent(new MessageEvent('messageerror'));
    expect(of('A')).toEqual(before);
  });

  it('of a pool takes every member along, and names the pool', () => {
    const { spawn, events } = setup();
    const w = spawn('A', { pool: 'p' });
    spawn('B', { pool: 'p' });
    w.dispatchEvent(new MessageEvent('messageerror'));
    const why =
      'worker_error: pool "p" restarted: its worker failed (A message from the isolate could not be deserialised)';
    expect(events.filter((e) => e.includes(': '))).toEqual([`A ${why}`, `B ${why}`]);
    expect(w.ended).toBe(true);
  });
});

describe('a worker that cannot be started', () => {
  it('leaves no connection on the bus, and is tried again after the backoff', () => {
    const { workers, events, spawn, of, told } = setup();
    workers.refused.add('A');
    expect(() => spawn('A')).toThrow('no worker "A"');
    expect(told('A', 'attach', 'detach').map(([t]) => t)).toEqual(['attach', 'detach']);
    expect(events).toContain('A spawn_failed: no worker');
    expect(of('A')?.state).toBe('restarting');
    workers.refused.clear();
    vi.advanceTimersByTime(249);
    expect(of('A')?.state).toBe('restarting');
    vi.advanceTimersByTime(1);
    expect(of('A')?.state).toBe('loading');
  });
});

describe('the end of a worker', () => {
  it('comes with `bye`, or when the grace is over', async () => {
    const { kernel, spawn } = setup();
    const [quick, stuck] = [spawn('Q'), spawn('S')];
    slow(stuck);
    const done: string[] = [];
    void kernel.stop('Q').then(() => done.push('Q'));
    void kernel.stop('S').then(() => done.push('S'));
    expect(quick.got.at(-1)).toMatchObject({ t: 'shutdown', p: { reason: 'stop', graceMs: 1000 } });
    await settle();
    expect(done).toEqual(['Q']);
    expect([quick.ended, stuck.ended]).toEqual([true, false]);
    vi.advanceTimersByTime(GRACE_MS - 1);
    expect(stuck.ended).toBe(false);
    vi.advanceTimersByTime(1);
    expect(stuck.ended).toBe(true);
    await settle();
    expect(done).toEqual(['Q', 'S']);
  });

  it('before the grace is over leaves the next worker alone when it is', () => {
    const { kernel, workers, spawn, sleep } = setup();
    const first = spawn('A', asks);
    const bye = slow(first);
    sleep('A', first);
    expect(first.got.at(-1)).toMatchObject({ p: { reason: 'suspend' } });
    bye();
    void kernel.resume('A');
    const next = workers.last('A');
    expect(next).not.toBe(first);
    vi.advanceTimersByTime(GRACE_MS * 2);
    expect(next.ended).toBe(false);
  });

  it('is told to the bus: what wakes a sleeping one is kept, unless it has a surface', async () => {
    const { kernel, spawn, told, sleep, clock, view } = setup();
    const surface = document.createElement('div');
    document.body.append(surface);
    const [v, h] = [spawn('V', { ...asks, surface }), spawn('H', asks)];
    view.show('V', false);
    clock.forward(100);
    sleep('H', h);
    sleep('V', v);
    await settle();
    expect([h.ended, v.ended]).toEqual([true, true]);
    expect(told('H', 'detach')).toEqual([
      ['detach', { isolateId: 'H', keepOffsets: true, wake: true, suspended: true }],
    ]);
    expect(told('V', 'detach')).toEqual([
      ['detach', { isolateId: 'V', keepOffsets: true, suspended: true }],
    ]);
    const s = spawn('S');
    void kernel.stop('S');
    await settle();
    expect(s.ended).toBe(true);
    expect(told('S', 'detach')).toEqual([['detach', { isolateId: 'S', keepOffsets: true }]]);
  });

  it('ends its inspector: only the next worker’s is answered', async () => {
    const { kernel, workers, spawn } = setup();
    const answers: string[] = [];
    const ask = async (port: MessagePort, id: string): Promise<void> => {
      const heard = new Promise((r) => port.addEventListener('message', r, { once: true }));
      port.addEventListener('message', () => answers.push(id));
      port.start();
      port.postMessage({ v: 1, t: 'snapshot', id, p: {} });
      await heard;
    };
    const old = portOf(spawn('A', { grants: { publish: [], subscribe: [], inspect: true } }));
    await ask(old, 'first');
    void kernel.restart('A');
    vi.advanceTimersByTime(0);
    void ask(old, 'late');
    const next = portOf(workers.last('A'));
    await ask(next, 'next');
    await ask(next, 'next again');
    expect(answers).not.toContain('late');
  });
});

describe('started while the last worker with its id shuts down', () => {
  it('waits for it, and starts once however often it was asked', async () => {
    const { kernel, workers, events, spawn } = setup();
    const old = spawn('A');
    const bye = slow(old);
    void kernel.stop('A');
    kernel.spawn({ id: 'A', src: 'unused.js' });
    for (let i = 0; i < 3; i++) {
      void kernel.restart('A');
      vi.advanceTimersByTime(0);
    }
    await settle();
    expect(workers.last('A')).toBe(old);
    events.length = 0;
    bye();
    await settle();
    expect(workers.made.filter((w) => w.name === 'A')).toHaveLength(2);
    expect(events).toEqual(['A restarting>loading']);
  });

  it('and started before it hears that the last one is gone: a failure still waits out the backoff', async () => {
    const { kernel, workers, events, spawn, sleep } = setup();
    const old = spawn('A', asks);
    const bye = slow(old);
    sleep('A', old);
    void kernel.restart('A');
    vi.advanceTimersByTime(0);
    expect(workers.last('A')).toBe(old);
    workers.refused.add('A');
    events.length = 0;
    bye();
    void kernel.restart('A');
    vi.advanceTimersByTime(0);
    await settle();
    expect(events.filter((e) => e.startsWith('A spawn_failed'))).toHaveLength(1);
    vi.advanceTimersByTime(249);
    expect(events.filter((e) => e.startsWith('A spawn_failed'))).toHaveLength(1);
  });

  it('waits for the newest of two that shut down', async () => {
    const { kernel, workers, spawn } = setup();
    const first = spawn('A');
    const bye = slow(first);
    void kernel.stop('A');
    // This one never gets a worker.
    kernel.spawn({ id: 'A', src: 'unused.js' });
    void kernel.stop('A');
    kernel.spawn({ id: 'A', src: 'unused.js' });
    expect(workers.last('A')).toBe(first);
    bye();
    await settle();
    expect(workers.made.filter((w) => w.name === 'A')).toHaveLength(2);
    expect(kernel.isolates()).toMatchObject([{ id: 'A', state: 'loading' }]);
  });
});

describe('what the supervisor decides', () => {
  it('a surface that goes to sleep keeps its picture, taken before the worker is told', async () => {
    const frames: (() => void)[] = [];
    vi.stubGlobal('requestAnimationFrame', (fn: () => void) => frames.push(fn));
    const { kernel, spawn, sleep, clock, view } = setup();
    const surface = document.createElement('div');
    document.body.append(surface);
    const w = spawn('A', { ...asks, surface });
    const patch = (id: number): void => {
      const el = { k: 'el', id, tag: 'p', ns: 'html', attrs: [], props: [], listen: [] };
      const batch = [['insert', 0, { ...el, children: [] }, null]];
      w.say('patch', { fmt: 'isoloop-dom@1', batch });
    };
    w.ready();
    patch(1);
    for (const fn of frames.splice(0)) fn();
    // Never drawn: the picture is of what the page shows.
    patch(2);
    view.show('A', false);
    clock.forward(100);
    const told: (string | undefined)[] = [];
    kernel.debug.onSurfaceWrite(() => told.push(w.got.at(-1)?.t));
    sleep('A', w);
    expect(told).toEqual(['init', 'init']);
    await settle();
    for (const fn of frames.splice(0)) fn();
    const shadow = surface.querySelector('iso-surface')?.shadowRoot;
    expect(shadow?.querySelectorAll('.iso-snapshot p')).toHaveLength(1);
    expect(shadow?.querySelectorAll('p')).toHaveLength(1);
  });

  it('only the last restart that was asked for counts', () => {
    const { kernel, workers, spawn, of } = setup();
    const fail = (): void => {
      workers.last('A').dispatchEvent(new Event('error', { cancelable: true }));
      expect(of('A')?.state).toBe('restarting');
    };
    spawn('A');
    fail();
    // The restart after 250 ms is given up for this one.
    void kernel.restart('A');
    vi.advanceTimersByTime(200);
    fail();
    vi.advanceTimersByTime(249);
    expect(of('A')?.state).toBe('restarting');
    vi.advanceTimersByTime(1);
    expect(of('A')?.state).toBe('loading');
  });

  it('a pool’s crash leaves alone a member that a listener has stopped by then', () => {
    const { kernel, spawn, of } = setup();
    const pool = spawn('A', { pool: 'p' });
    for (const id of ['B', 'C']) spawn(id, { pool: 'p' });
    kernel.on('isolate:crash', (e) => {
      if (e.id === 'B') void kernel.stop('C');
    });
    pool.dispatchEvent(new ErrorEvent('error', { message: 'x', cancelable: true }));
    expect([of('A')?.state, of('B')?.state, of('C')]).toEqual([
      'restarting',
      'restarting',
      undefined,
    ]);
    // It still has its time to shut down, so the worker they shared isn't ended yet.
    expect(pool.ended).toBe(false);
  });

  it('a pool member that stops responding takes along one that has just started', () => {
    const { spawn, of, events, clock } = setup({
      heartbeat: { blockedAfterMs: 400, killAfterMs: 1000 },
    });
    const w = spawn('A', { pool: 'p' });
    w.dispatchEvent(
      new MessageEvent('message', {
        data: { v: 1, t: 'ready', isolate: 'A', p: { renderFmt: 'none' } },
      }),
    );
    // In steps the page isn't late for, since time in which it is doesn't count.
    const pass = (ms: number): void => {
      for (let i = 0; i < ms; i += 50) {
        clock.forward(50);
        clock.check();
      }
    };
    pass(500);
    expect(of('A')?.state).toBe('blocked');
    spawn('B', { pool: 'p' });
    pass(600);
    const why =
      'unresponsive: pool "p" restarted: its worker stopped responding (No heartbeat for 1000 ms)';
    expect(events.filter((e) => e.includes(': '))).toEqual([`A ${why}`, `B ${why}`]);
  });
});

describe('the worker budget', () => {
  it('is 32, and the warning comes once, with the count', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { kernel, spawn } = setup();
    const over: unknown[] = [];
    kernel.on('workers:budget', (e) => over.push(e));
    for (let i = 0; i < 32; i++) spawn(`i${i}`);
    expect(over).toEqual([]);
    spawn('one more');
    spawn('another');
    expect(over).toEqual([{ live: 33, budget: 32 }]);
    expect(warn.mock.calls).toEqual([
      [
        'Isoloop: 33 isolate workers are running, more than the budget of 32. Each worker has its own heap; see ADR 0001.',
      ],
    ]);
  });
});

describe('kernel.debug.messages()', () => {
  it('counts a message from a pool once, one without a type as "?", and those of the bus', () => {
    const { kernel, spawn } = setup();
    const w = spawn('A', { pool: 'p' });
    spawn('B', { pool: 'p' });
    const before = kernel.debug.messages();
    w.say('beat', { lagMs: 0 });
    w.dispatchEvent(new MessageEvent('message', { data: null }));
    w.dispatchEvent(new MessageEvent('message', { data: { t: 1 } }));
    expect(before).toEqual({ ready: 1 });
    expect(kernel.debug.messages()).toEqual({ ready: 1, beat: 1, '?': 2 });
  });
});
