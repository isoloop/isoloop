// The host's own bus connections (`kernel.subscribe`, `kernel.respond` and the
// one `kernel.watch` shares), pool hubs, inspection taps and the host's calls
// when the bus restarts, fails for good or is destroyed: in which order a new
// bus gets them, how often each commits, and what still reaches a callback.
// The bus worker is a stand-in on the page, so a test holds the bus's ends of
// the ports and nothing arrives between two steps.
import type { BusToIsolate, CallResult, HostToBus } from '@isoloop/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import list from '../__fixtures__/contracts';
import { DEFAULT_SUPERVISOR_CONFIG, type SupervisorConfig } from '../supervisor/machine';
import { createBusController } from './controller';
import type { BusController, BusControllerEvents, BusControllerOptions } from './controller-types';

const TOPIC = 'count.v1';
const GRANTS = { publish: ['*'], subscribe: ['*'] };
const noop = (): void => {};

/** The real one: the tests fake `setTimeout` for the controller. */
const realSetTimeout = globalThis.setTimeout.bind(globalThis);
const sleep = (ms: number): Promise<void> => new Promise((r) => realSetTimeout(r, ms));
/** `vi.waitUntil` would move the faked timers on. */
async function until(ok: () => boolean): Promise<void> {
  // oxlint-disable-next-line no-await-in-loop -- a poll
  while (!ok()) await sleep(5);
}

/** What `importWatches` loads. */
type WatchCode = Awaited<ReturnType<NonNullable<BusControllerOptions['importWatches']>>>;

type Sent = { t: string; id?: string; p: Record<string, unknown> };

/** What the host sent, in order, to a bus worker or on any port, since the list was last emptied. */
const sent: Sent[] = [];
/** The bus's ends of the ports, by connection; the live bus's only. */
const ports = new Map<string, MessagePort>();

class PageBus extends EventTarget {
  postMessage(msg: HostToBus): void {
    if (msg.t === 'boot') ports.clear();
    if (msg.t === 'attach') {
      ports.set(msg.p.isolateId, msg.p.port);
      msg.p.port.start();
    }
    sent.push({ ...msg });
  }
  terminate(): void {}
}

const controllers: BusController[] = [];
beforeEach(() => {
  sent.length = 0;
  ports.clear();
  vi.stubGlobal('Worker', PageBus);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  // oxlint-disable-next-line typescript/unbound-method -- called with the port as `this` below
  const post = MessagePort.prototype.postMessage;
  vi.spyOn(MessagePort.prototype, 'postMessage').mockImplementation(function (
    this: MessagePort,
    msg: Sent,
  ) {
    sent.push(msg);
    post.call(this, msg);
  });
});
afterEach(() => {
  for (const c of controllers.splice(0)) c.destroy();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const BACKOFF_MS = 20;
const backoff = { initialMs: BACKOFF_MS, factor: 1, maxMs: BACKOFF_MS };

function setup(
  o: Partial<BusControllerOptions> = {},
  supervisor: Partial<SupervisorConfig> = {},
  events: Partial<BusControllerEvents> = {},
): BusController {
  const c = createBusController({
    workerUrl: 'about:blank',
    contracts: { url: 'about:blank', list },
    heartbeatMs: 100,
    supervisor: { ...DEFAULT_SUPERVISOR_CONFIG, backoff, ...supervisor },
    dev: false,
    events: {
      ready: noop,
      recovered: noop,
      degraded: noop,
      crash: noop,
      restart: noop,
      failed: noop,
      metrics: noop,
      reattach: noop,
      wake: noop,
      seed: noop,
      orphaned: noop,
      ...events,
    },
    ...o,
  });
  controllers.push(c);
  return c;
}

/** Starts the next bus. It runs as one task: no microtask comes before it returns. */
const startNext = (): void => void vi.advanceTimersByTime(BACKOFF_MS);
const sentOf = (t: string): Sent[] => sent.filter((m) => m.t === t);

/** The bus's end of a connection's port, once it's attached. */
async function portOf(id: string): Promise<MessagePort> {
  await until(() => ports.has(id));
  const port = ports.get(id);
  if (!port) throw new Error(`no port for ${id}`);
  return port;
}
const FIRST = 'isoloop:host:1';
const SECOND = 'isoloop:host:2';
const WATCH = 'isoloop:host:watch';

const deliver = (port: MessagePort, seq: number, offset: number): void => {
  const req = { from: 'host', id: `r${offset}` };
  const records = [{ offset, value: offset, ts: 0, producer: 'host', req }];
  port.postMessage({
    v: 1,
    t: 'deliver',
    p: { topic: TOPIC, records, seq },
  } satisfies BusToIsolate);
};
const view = (port: MessagePort, value: number): void => {
  const values = [{ key: null, version: value, value }];
  port.postMessage({
    v: 1,
    t: 'view',
    p: { topic: TOPIC, vseq: 1, values },
  } satisfies BusToIsolate);
};

/** One message as a line of the order test. */
const line = (m: Sent): string => {
  if (m.t === 'attach')
    return `attach ${String(m.p['isolateId'])}${m.p['reattach'] ? ' again' : ''}`;
  if (m.t === 'tap') return `tap ${String(m.p['topics'])}`;
  if (m.t === 'publish' || m.t === 'request') return `${m.t} ${String(m.p['value'])}`;
  return 'topic' in m.p ? `${m.t} ${String(m.p['topic'])}` : m.t;
};

describe('what a new bus gets again', () => {
  it('responders, the calls that waited, taps, then the other connections in the order they were made', async () => {
    const log: string[] = [];
    const c = setup(
      {},
      {},
      {
        restart: () => sent.push({ t: 'bus:restart', p: {} }),
        // As the kernel answers it.
        reattach: (id) => void c.connect(id, GRANTS, { reattach: true }),
      },
    );
    /** Restarts the bus, with `inGap` done while none runs; returns what the new one had got when its start returned. */
    const restart = (inGap: () => void): string[] => {
      c.crash();
      inGap();
      sent.length = 0;
      startNext();
      return sent.map(line);
    };
    const subscribe = (topic: string) => c.subscribe({ topic, from: 'latest', fn: noop });

    /** The worker of a pool, logging each new port it's handed. */
    const hub = (pool: string) => (_port: MessagePort, again: boolean) => {
      if (again) log.push(`hub ${pool}`);
    };

    c.connect('A', GRANTS);
    subscribe('sub1');
    c.respond('res1', noop);
    c.connectHub('p', hub('p'));
    c.tap({ topics: ['tap1'] }, noop);
    c.watch('watched', noop);
    await until(() => ports.has(WATCH) && sentOf('watch').length === 1);
    void c.publish('t', undefined, 'a');
    subscribe('sub2');
    void c.request('t', undefined, 'b', { timeoutMs: 60_000 });
    c.connect('B', GRANTS);
    c.respond('res2', noop);
    c.connectHub('q', hub('q'));
    c.tap({ topics: ['tap2'] }, noop);

    const calls = ['publish a', 'request b'];
    const others = [
      'attach A again',
      'attach isoloop:host:1 again',
      'subscribe sub1',
      'attach isoloop:hub:p:1 again',
      'attach isoloop:host:watch again',
      'watch watched',
      'attach isoloop:host:5 again',
      'subscribe sub2',
      'attach B again',
      'attach isoloop:hub:q:2 again',
    ];
    expect(
      restart(() => {
        void c.publish('t', undefined, 'c');
        c.respond('res3', noop);
      }),
    ).toEqual([
      'boot',
      'attach isoloop:host:2 again',
      'subscribe res1',
      'attach isoloop:host:7 again',
      'subscribe res2',
      // Made while no bus ran: the first it's connected to.
      'attach isoloop:host:10',
      'subscribe res3',
      ...calls,
      'publish c',
      'bus:restart',
      'tap tap1',
      'tap tap2',
      ...others,
    ]);
    expect(
      restart(() => {
        void c.publish('t', undefined, 'd');
      }),
    ).toEqual([
      'boot',
      'attach isoloop:host:2 again',
      'subscribe res1',
      'attach isoloop:host:7 again',
      'subscribe res2',
      'attach isoloop:host:10 again',
      'subscribe res3',
      ...calls,
      'publish c',
      'publish d',
      'bus:restart',
      'tap tap1',
      'tap tap2',
      ...others,
    ]);
    expect(log).toEqual(['hub p', 'hub q', 'hub p', 'hub q']);
  });

  it('nothing about a connection that ended before, while a bus ran or while none did', async () => {
    const told: string[] = [];
    const c = setup({}, {}, { reattach: (id) => told.push(id) });
    const start = [
      () => c.subscribe({ topic: 'sub', from: 'latest', fn: noop }),
      () => c.respond('res', noop),
    ];
    // Ids 1 to 6: one of each that ends with the bus up, that ends with none, and that stays.
    const offs = [0, 1, 2].map(() => start.map((make) => make()));
    for (const off of offs[0] ?? []) off();
    c.crash();
    for (const off of offs[1] ?? []) off();
    sent.length = 0;
    startNext();
    expect(sent.map(line)).toEqual([
      'boot',
      'attach isoloop:host:6 again',
      'subscribe res',
      'attach isoloop:host:5 again',
      'subscribe sub',
    ]);
    expect(told).toEqual([]);
  });
});

/** Nothing is committed before the interval has passed, and one `commits` goes out then. */
const waitsForInterval = (): void => {
  vi.advanceTimersByTime(999);
  expect(sentOf('commits')).toEqual([]);
  vi.advanceTimersByTime(1);
  expect(sentOf('commits')).toHaveLength(1);
  sent.length = 0;
};

describe('`commitIntervalMs` is how long a commit waits, also after a bus restart', () => {
  it.each<[string, string, (c: BusController, got: () => void) => void]>([
    ['kernel.subscribe', FIRST, (c, fn) => void c.subscribe({ topic: TOPIC, from: 'latest', fn })],
    ['kernel.respond', FIRST, (c) => void c.respond(TOPIC, noop)],
    ['kernel.watch', WATCH, (c, fn) => void c.watch(TOPIC, fn)],
  ])('%s', async (name, id, start) => {
    const c = setup({ commitIntervalMs: 1000 });
    let got = 0;
    start(c, () => got++);
    /** One record or view arrives and is settled. */
    const receive = async (): Promise<void> => {
      const port = await portOf(id);
      if (name === 'kernel.watch') {
        await until(() => sentOf('watch').length === 1);
        view(port, 1);
      } else deliver(port, 1, 0);
      // A request is settled once its reply has gone out.
      await until(() => (name === 'kernel.respond' ? sentOf('reply').length === 1 : got === 1));
      got = 0;
    };
    await receive();
    waitsForInterval();
    c.crash();
    startNext();
    await receive();
    waitsForInterval();
  });
});

it('a kernel.respond connection commits what the new bus delivered, whatever the old one had', async () => {
  const c = setup();
  // The old bus's request never settles, and has a higher offset than the new bus's.
  const got: number[] = [];
  c.respond(TOPIC, (r) => {
    got.push(r.offset);
    return r.offset === 5 ? new Promise(noop) : null;
  });
  deliver(await portOf(FIRST), 1, 5);
  await until(() => got.length === 1);
  c.crash();
  sent.length = 0;
  startNext();
  deliver(await portOf(FIRST), 1, 0);
  await until(() => sentOf('reply').length === 1);
  vi.advanceTimersByTime(100);
  expect(sentOf('commits').map((m) => m.p)).toEqual([
    { offsets: [{ topic: TOPIC, offset: 0, seq: 1 }] },
  ]);
});

describe('the signals of running kernel.respond handlers, of every responder', () => {
  it.each<[string, (c: BusController) => void]>([
    ['abort inside the call that ends the bus', (c) => c.crash()],
    ['abort inside destroy()', (c) => c.destroy()],
  ])('%s', async (_, end) => {
    const c = setup();
    const signals: AbortSignal[] = [];
    for (const topic of ['res1', 'res2'])
      c.respond(topic, (_r, signal) => {
        signals.push(signal);
        return new Promise(noop);
      });
    for (const port of await Promise.all([FIRST, SECOND].map(portOf))) deliver(port, 1, 0);
    await until(() => signals.length === 2);
    expect(signals.map((s) => s.aborted)).toEqual([false, false]);
    end(c);
    expect(signals.map((s) => s.aborted)).toEqual([true, true]);
  });
});

describe('what arrives as the controller is destroyed', () => {
  it('a delivery reaches no kernel.subscribe callback', async () => {
    const c = setup();
    const seen: string[] = [];
    for (const name of ['one', 'two'])
      c.subscribe({ topic: TOPIC, from: 'latest', fn: (r) => seen.push(`${name}: ${r.offset}`) });
    const both = [await portOf(FIRST), await portOf(SECOND)];
    for (const port of both) deliver(port, 1, 0);
    await until(() => seen.length === 2);
    for (const port of both) deliver(port, 2, 1);
    c.destroy();
    await sleep(50);
    expect(new Set(seen)).toEqual(new Set(['one: 0', 'two: 0']));
  });

  it('a view reaches no kernel.watch callback', async () => {
    const c = setup();
    const seen: unknown[] = [];
    c.watch(TOPIC, (v) => void seen.push(v.get(null)));
    const port = await portOf(WATCH);
    await until(() => sentOf('watch').length === 1);
    view(port, 1);
    await until(() => seen.length === 1);
    view(port, 2);
    c.destroy();
    await sleep(50);
    expect(seen).toEqual([1]);
  });

  it('watch code that loads after it starts no watch', async () => {
    let load!: () => void;
    const create = vi.fn<WatchCode['createWatchConnection']>();
    const code = new Promise<WatchCode>((r) => {
      load = () => {
        r({ createWatchConnection: create });
      };
    });
    const c = setup({ importWatches: () => code });
    c.watch(TOPIC, noop);
    c.destroy();
    sent.length = 0;
    load();
    await sleep(20);
    expect(create).not.toHaveBeenCalled();
    expect(sent).toEqual([]);
  });
});

describe('a bus that fails for good', () => {
  const DOWN = ['[isoloop] kernel.watch', expect.objectContaining({ code: 'bus_unavailable' })];

  it.each([
    ['at its first crash', 0],
    ['after two restarts', 2],
  ])(
    '%s: a watch it had not answered is reported, and its connection is let go',
    async (_, restarts) => {
      const error = vi.spyOn(console, 'error').mockImplementation(noop);
      const c = setup({}, { maxRestarts: restarts });
      const unwatch = c.watch(TOPIC, noop);
      await until(() => sentOf('watch').length === 1);
      for (let i = 0; i < restarts; i++) {
        c.crash();
        startNext();
      }
      await sleep(20);
      expect(error).not.toHaveBeenCalled();
      sent.length = 0;
      c.crash();
      // In the same task: the connection is gone already, so the bus isn't told.
      unwatch();
      expect(sent).toEqual([]);
      await sleep(20);
      expect(error.mock.calls).toEqual([DOWN]);
      // One made later finds no bus to ask.
      c.watch('other.v1', noop);
      await sleep(20);
      expect(error.mock.calls).toEqual([DOWN, DOWN]);
      expect(sent).toEqual([]);
    },
  );

  it('a subscription or responder made later gets no connection', () => {
    const c = setup({}, { strategy: 'never' });
    c.crash();
    sent.length = 0;
    c.subscribe({ topic: TOPIC, from: 'latest', fn: noop });
    c.respond(TOPIC, noop);
    expect(sent).toEqual([]);
  });

  it('only isolates are told, not the connections of the host itself', async () => {
    const told: string[] = [];
    const c = setup({}, { maxRestarts: 1 }, { reattach: (id) => told.push(id) });
    c.connect('A', GRANTS);
    c.subscribe({ topic: TOPIC, from: 'latest', fn: noop });
    c.respond(TOPIC, noop);
    c.watch(TOPIC, noop);
    await portOf(WATCH);
    c.connectHub('p', noop);
    c.connect('B', GRANTS);
    c.crash();
    startNext();
    expect(told.splice(0)).toEqual(['A', 'B']);
    c.crash();
    expect(told).toEqual(['A', 'B']);
  });
});

/** The next message that arrives on `port`. */
const nextOn = (port: MessagePort): Promise<unknown> =>
  new Promise((resolve) => {
    port.addEventListener('message', (e) => resolve(e.data), { once: true });
    port.start();
  });
/** What a port answers to one message. */
const ask = (port: MessagePort): Promise<unknown> => {
  const answer = nextOn(port);
  port.postMessage({ v: 1, t: 'publish', id: 'q', p: { topic: TOPIC, value: 1 } });
  return answer;
};
const REJECTED = {
  v: 1,
  t: 'result',
  re: 'q',
  p: { ok: false, error: { code: 'bus_unavailable', message: 'The bus is down' } },
};

describe("the ports a pool's worker is handed", () => {
  it.each([
    ['at its first crash', 0],
    ['after two restarts', 2],
  ])(
    'a bus that fails for good %s: each gets its own that rejects, in the call that ends the bus, after the isolates are told',
    async (_, restarts) => {
      const log: string[] = [];
      const ends: MessagePort[] = [];
      const c = setup(
        {},
        { maxRestarts: restarts },
        { failed: () => log.push('bus:failed'), reattach: (id) => log.push(`isolate ${id}`) },
      );
      const hub = (pool: string, worker: string) =>
        c.connectHub(pool, (port, again) => {
          log.push(`${worker}${again ? ' again' : ''}`);
          ends.push(port);
        });
      hub('p', 'worker 1');
      c.connect('A', GRANTS);
      const end = hub('q', 'worker 2');
      hub('q', 'worker 3');
      hub('r', 'worker 4');
      c.connect('B', GRANTS);
      // The first worker of `q` ends, and another one starts.
      end();
      hub('q', 'worker 5');
      for (let i = 0; i < restarts; i++) {
        c.crash();
        startNext();
      }
      log.length = 0;
      ends.length = 0;
      c.crash();
      expect(log).toEqual([
        'bus:failed',
        'isolate A',
        'isolate B',
        'worker 1 again',
        'worker 3 again',
        'worker 4 again',
        'worker 5 again',
      ]);
      expect(new Set(ends).size).toBe(4);
      expect(await Promise.all(ends.map(ask))).toEqual([REJECTED, REJECTED, REJECTED, REJECTED]);
    },
  );

  it('one started after the bus has failed for good gets a port that rejects, at once', async () => {
    const c = setup({}, { strategy: 'never' });
    c.connectHub('before', noop);
    c.crash();
    sent.length = 0;
    const got: [MessagePort, boolean][] = [];
    const ends = ['p', 'q'].map((pool) => c.connectHub(pool, (...args) => got.push(args)));
    expect(got.map(([, again]) => again)).toEqual([false, false]);
    expect(await Promise.all(got.map(([port]) => ask(port)))).toEqual([REJECTED, REJECTED]);
    sent.length = 0;
    for (const end of ends) end();
    expect(sent).toEqual([]);
  });

  it('one started while no bus runs gets its port at once: the next bus attaches it as new, the one after again', () => {
    const c = setup();
    const again: boolean[] = [];
    c.crash();
    c.connectHub('p', (_port, reattach) => again.push(reattach));
    expect(again).toEqual([false]);
    sent.length = 0;
    startNext();
    expect(sent.map(line)).toEqual(['boot', 'attach isoloop:hub:p:1']);
    c.crash();
    sent.length = 0;
    startNext();
    expect(sent.map(line)).toEqual(['boot', 'attach isoloop:hub:p:1 again']);
    expect(again).toEqual([false, true]);
  });

  it('none goes to the worker of a pool that ended, while a bus ran or while none did', () => {
    const c = setup();
    const handed: string[] = [];
    const [endP, endQ] = ['p', 'q', 'r'].map((pool) =>
      c.connectHub(pool, (_port, again) => {
        if (again) handed.push(pool);
      }),
    );
    endP?.();
    c.crash();
    endQ?.();
    for (let i = 0; i < 2; i++) {
      sent.length = 0;
      startNext();
      expect(sent.map(line)).toEqual(['boot', 'attach isoloop:hub:r:3 again']);
      c.crash();
    }
    expect(handed).toEqual(['r', 'r']);
  });
});

/** What the live bus was asked to open for taps, without the ports. */
const openedTaps = (): unknown[] =>
  sentOf('tap').map(({ p }) => {
    const { port, ...rest } = p;
    expect(port).toBeInstanceOf(MessagePort);
    return rest;
  });
/** The bus's ends of the taps opened since `sent` was last emptied. */
const tapPorts = (): MessagePort[] =>
  sentOf('tap').map(({ p }) => {
    if (!(p['port'] instanceof MessagePort)) throw new Error('no port');
    return p['port'];
  });
const skipped = (count: number) => ({ v: 1, t: 'skipped', p: { count } }) as const;

describe('inspection taps', () => {
  it('keep their topics and `maxPerSec` on every new bus', () => {
    const c = setup();
    c.tap({ topics: ['one', 'two'], maxPerSec: 5 }, noop);
    c.tap({ topics: ['*'] }, noop);
    c.tap({ topics: ['three'], maxPerSec: 7 }, noop);
    const want = [
      { topics: ['one', 'two'], maxPerSec: 5 },
      { topics: ['*'] },
      { topics: ['three'], maxPerSec: 7 },
    ];
    expect(openedTaps()).toStrictEqual(want);
    for (let i = 0; i < 2; i++) {
      c.crash();
      // Opened while no bus runs: the next one opens it once.
      c.tap({ topics: ['gap'], maxPerSec: i }, noop);
      sent.length = 0;
      startNext();
      const got = openedTaps();
      expect(got).toHaveLength(want.push({ topics: ['gap'], maxPerSec: i }));
      expect(got).toEqual(expect.arrayContaining(want));
    }
  });

  it('a callback that throws is logged, and still gets the next message', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(noop);
    const c = setup();
    const got: unknown[] = [];
    const oops = new Error('oops');
    c.tap({ topics: ['*'] }, (m) => {
      got.push(m);
      if (got.length === 1) throw oops;
    });
    const [port] = tapPorts();
    port?.postMessage(skipped(1));
    port?.postMessage(skipped(2));
    await until(() => got.length === 2);
    expect(got).toEqual([skipped(1), skipped(2)]);
    expect(error.mock.calls).toEqual([['[isoloop] tap handler threw', oops]]);
  });

  it('one that ends tells the bus on its own port, also after a restart, and no later bus opens it', async () => {
    const c = setup();
    const ends = ['a', 'b', 'c', 'd'].map((topic) => c.tap({ topics: [topic] }, noop));
    const told: string[] = [];
    const listen = (names: string[]): void => {
      for (const [i, port] of tapPorts().entries()) {
        port.addEventListener('message', (e: MessageEvent<Sent>) => {
          told.push(`${e.data.t} ${names[i]}`);
        });
        port.start();
      }
    };
    listen(['a', 'b', 'c', 'd']);
    ends[1]?.();
    ends[1]?.();
    await until(() => told.length > 0);
    await sleep(20);
    expect(told).toEqual(['close b']);
    c.crash();
    ends[3]?.();
    await sleep(20);
    sent.length = 0;
    startNext();
    expect(sent.map(line)).toEqual(['boot', 'tap a', 'tap c']);
    told.length = 0;
    listen(['a', 'c']);
    ends[0]?.();
    await until(() => told.length > 0);
    await sleep(20);
    expect(told).toEqual(['close a']);
    c.crash();
    sent.length = 0;
    startNext();
    expect(sent.map(line)).toEqual(['boot', 'tap c']);
  });

  it('what arrives as the controller is destroyed reaches no callback', async () => {
    const c = setup();
    const got: string[] = [];
    for (const name of ['one', 'two'])
      c.tap({ topics: ['*'] }, (m) => {
        if (m.t === 'skipped') got.push(`${name}: ${m.p.count}`);
      });
    const both = tapPorts();
    for (const port of both) port.postMessage(skipped(1));
    await until(() => got.length === 2);
    for (const port of both) port.postMessage(skipped(2));
    c.destroy();
    for (const port of both) port.postMessage(skipped(3));
    await sleep(50);
    expect(new Set(got)).toEqual(new Set(['one: 1', 'two: 1']));
  });
});

/** Collects what each call ended with, since one that never settles can't be awaited. */
function collect(calls: Promise<CallResult>[]): CallResult[] {
  const got: CallResult[] = [];
  for (const call of calls) void call.then((r) => got.push(r));
  return got;
}
const publish = (c: BusController, value: string): Promise<CallResult> =>
  c.publish('t', undefined, value);
const request = (c: BusController, value: string) =>
  c.request('t', undefined, value, { timeoutMs: 60_000 });

/** What the live bus was asked to drop and read. */
const asked = (): unknown[] => sent.filter((m) => m.t === 'drop' || m.t === 'read').map((m) => m.p);

describe('the calls of the host itself', () => {
  it('`drop` and `read`: unanswered, they reject as the bus dies; made while none runs, the next bus gets them, once', async () => {
    const LOST = {
      ok: false,
      error: { code: 'bus_unavailable', message: 'The bus restarted before answering' },
    };
    const c = setup();
    let open = collect([c.drop('a', false), c.read('b', 1), c.drop('c', true), c.read('d', 2)]);
    const want = [
      { topic: 'a', force: false },
      { topic: 'b', last: 1 },
      { topic: 'c', force: true },
      { topic: 'd', last: 2 },
    ];
    expect(asked()).toEqual(want);
    // Each round: the calls the bus has are lost with it, and those made meanwhile wait for the next.
    for (const n of [1, 2, 3]) {
      expect(open).toEqual([]);
      c.crash();
      const waiting = collect([c.drop('e', n > 1), c.read('f', n)]);
      // oxlint-disable-next-line no-await-in-loop -- one bus after the other
      await sleep(20);
      expect(open).toEqual(Array.from({ length: n === 1 ? 4 : 2 }, () => LOST));
      expect(waiting).toEqual([]);
      sent.length = 0;
      startNext();
      expect(asked()).toEqual([
        { topic: 'e', force: n > 1 },
        { topic: 'f', last: n },
      ]);
      open = waiting;
    }
  });

  it('a `drop` and a `read` made in an `abort` listener as the bus dies go to the next bus, once', async () => {
    const c = setup();
    let running = false;
    let made: CallResult[] | undefined;
    c.respond(TOPIC, (_r, signal) => {
      running = true;
      signal.addEventListener('abort', () => {
        made = collect([c.drop('a', false), c.read('b', 1)]);
      });
      return new Promise(noop);
    });
    deliver(await portOf(FIRST), 1, 0);
    await until(() => running);
    c.crash();
    await sleep(20);
    expect(made).toEqual([]);
    sent.length = 0;
    startNext();
    expect(asked()).toEqual([
      { topic: 'a', force: false },
      { topic: 'b', last: 1 },
    ]);
  });

  it('a publish and a request carry what they were called with', () => {
    const c = setup();
    void c.publish('t', undefined, 'a');
    void c.publish('t', 'k', 'b');
    void c.request('t', undefined, 'c', { timeoutMs: 100 }).result;
    void c.request('t', 'k', 'd', { timeoutMs: 200, via: 'mcp' }).result;
    const epoch = sentOf('publish')[0]?.p['epoch'];
    expect([...sentOf('publish'), ...sentOf('request')].map((m) => m.p)).toStrictEqual([
      { topic: 't', value: 'a', epoch, seq: 1 },
      { topic: 't', key: 'k', value: 'b', epoch, seq: 2 },
      { topic: 't', value: 'c', timeoutMs: 100, epoch, seq: 3 },
      { topic: 't', key: 'k', value: 'd', timeoutMs: 200, via: 'mcp', epoch, seq: 4 },
    ]);
  });

  it('publishes and requests carry one `epoch` and a rising `seq`, before and after a restart', () => {
    const c = setup();
    const ids = (): unknown[] =>
      sent
        .filter((m) => m.t === 'publish' || m.t === 'request')
        .map((m) => [m.id, m.p['epoch'], m.p['seq']]);
    void publish(c, 'a');
    void request(c, 'b').result;
    const epoch = sentOf('publish')[0]?.p['epoch'];
    expect(epoch).toEqual(expect.any(Number));
    const before = [
      ['h1', epoch, 1],
      ['h2', epoch, 2],
    ];
    expect(ids()).toEqual(before);
    c.crash();
    void request(c, 'c').result;
    sent.length = 0;
    startNext();
    void publish(c, 'd');
    // Those sent again keep theirs: a bus that wrote one already knows it by them.
    const after = [...before, ['h3', epoch, 3], ['h4', epoch, 4]];
    expect(ids()).toEqual(after);
    c.crash();
    // The same for one made in a later gap.
    void publish(c, 'e');
    after.push(['h5', epoch, 5]);
    for (let i = 0; i < 2; i++) {
      sent.length = 0;
      startNext();
      expect(ids()).toEqual(after);
      c.crash();
    }
    // Another controller is another producer.
    sent.length = 0;
    void publish(setup(), 'a');
    expect(sentOf('publish')[0]?.p['epoch']).not.toBe(epoch);
  });

  it('a cancelled request goes to no later bus, whether it was sent, waiting or sent again', () => {
    const c = setup();
    const sentOnce = request(c, 'sent');
    const again = request(c, 'again');
    void request(c, 'kept').result;
    sentOnce.cancel();
    c.crash();
    const waiting = request(c, 'waiting');
    waiting.cancel();
    sent.length = 0;
    startNext();
    expect(sent.map(line)).toEqual(['boot', 'request again', 'request kept']);
    again.cancel();
    c.crash();
    sent.length = 0;
    startNext();
    expect(sent.map(line)).toEqual(['boot', 'request kept']);
  });

  it('every kind that waits for an answer rejects when the bus fails for good', async () => {
    const c = setup({}, { strategy: 'never' });
    const got = collect([
      publish(c, 'a'),
      request(c, 'b').result,
      c.drop('c', false),
      c.read('d', 1),
      publish(c, 'e'),
    ]);
    c.crash();
    await sleep(20);
    expect(got.map((r) => (r.ok ? 'ok' : r.error.code))).toEqual(
      Array.from({ length: 5 }, () => 'bus_unavailable'),
    );
  });
});

it('what the `abort` listener of a kernel.respond handler connects as the bus dies is new to the next bus, not connected again', async () => {
  const told: string[] = [];
  const c = setup({}, {}, { reattach: (id) => told.push(id) });
  let running = false;
  c.respond(TOPIC, (_r, signal) => {
    running = true;
    signal.addEventListener('abort', () => {
      c.subscribe({ topic: 'sub', from: 'latest', fn: noop });
      c.connect('new', GRANTS);
      c.connectHub('p', noop);
      c.tap({ topics: ['tap'] }, noop);
    });
    return new Promise(noop);
  });
  deliver(await portOf(FIRST), 1, 0);
  await until(() => running);
  sent.length = 0;
  c.crash();
  // The subscribe waits on the new port; everything else waits for the next bus.
  expect(sent.map(line)).toEqual(['subscribe sub']);
  sent.length = 0;
  startNext();
  expect(sent.map(line)).toEqual([
    'boot',
    'attach isoloop:host:1 again',
    `subscribe ${TOPIC}`,
    'attach isoloop:host:2',
    'attach new',
    'attach isoloop:hub:p:1',
    'tap tap',
  ]);
  expect(told).toEqual([]);
});
