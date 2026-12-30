// What the controller remembers from one bus worker to the next: whether a new
// one follows another, whether it sets the newest stored records aside (ADR
// 0007, decision 5), which calls and connections it gets, that a contracts
// error is final, and who is told first when the bus fails for good. The bus
// worker is a stand-in on the page, and the test moves the clock.
import type {
  BusToHost,
  BusToIsolate,
  CallResult,
  DeliveryConfig,
  HostToBus,
} from '@isoloop/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import list from '../__fixtures__/contracts';
import { DEFAULT_SUPERVISOR_CONFIG } from '../supervisor/machine';
import { createBusController } from './controller';
import type { BusController, BusControllerEvents } from './controller-types';

const noop = (): void => {};
/** The real one: the tests fake `setTimeout` for the controller. */
const realSetTimeout = globalThis.setTimeout.bind(globalThis);
type Boot = Extract<HostToBus, { t: 'boot' }>['p'];

const boots: Boot[] = [];
/** What the live bus was sent on its control port, as `type` or `type id`. */
const got: string[] = [];
let bus: PageBus;
class PageBus extends EventTarget {
  constructor() {
    super();
    // oxlint-disable-next-line typescript/no-this-alias -- the live bus, for the test
    bus = this;
  }
  postMessage(msg: HostToBus): void {
    if (msg.t === 'boot') {
      // As a worker's `postMessage` does, this reads the getters of the page's config.
      structuredClone(msg.p.delivery);
      boots.push(msg.p);
      got.length = 0;
    }
    got.push(msg.t === 'attach' ? `attach ${msg.p.isolateId}` : msg.t);
  }
  terminate(): void {}
  say(data: BusToHost): void {
    this.dispatchEvent(new MessageEvent('message', { data }));
  }
}

let now = 0;
const controllers: BusController[] = [];
beforeEach(() => {
  boots.length = 0;
  now = 10_000;
  vi.stubGlobal('Worker', PageBus);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  vi.spyOn(performance, 'now').mockImplementation(() => now);
});
afterEach(() => {
  for (const c of controllers.splice(0)) c.destroy();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function setup(
  events: Partial<BusControllerEvents> = {},
  maxRestarts = 20,
  delivery?: DeliveryConfig,
) {
  const failed: unknown[] = [];
  const c = createBusController({
    workerUrl: 'about:blank',
    contracts: { url: 'about:blank', list },
    heartbeatMs: 100,
    supervisor: {
      ...DEFAULT_SUPERVISOR_CONFIG,
      maxRestarts,
      backoff: { initialMs: 20, factor: 1, maxMs: 20 },
    },
    dev: false,
    inboxLimit: 3,
    ...(delivery ? { delivery } : {}),
    events: {
      ready: noop,
      recovered: noop,
      degraded: noop,
      crash: noop,
      restart: noop,
      failed: (f) => failed.push(f),
      metrics: noop,
      reattach: noop,
      wake: noop,
      seed: noop,
      orphaned: noop,
      ...events,
    },
  });
  controllers.push(c);
  /** The live bus crashes and the next one starts. */
  const crash = (): void => {
    c.crash();
    vi.advanceTimersByTime(20);
  };
  return { c, crash, failed };
}
/** The live bus is ready, and runs for `ms`. */
const runs = (ms: number): void => {
  bus.say({ v: 1, t: 'ready', p: { engine: 'test', storage: 'memory', restored: [] } });
  now += ms;
};
/** Whether each bus so far was started in safe mode. */
const safe = (): boolean[] => boots.map((b) => b.safeMode === true);

describe('what a new bus is told as it starts', () => {
  it('every one after the first is told that it follows another', () => {
    const { crash } = setup();
    crash();
    crash();
    expect(boots.map((b) => b.restart === true)).toEqual([false, true, true]);
  });

  it('safe mode comes after two crashes in a row while loading, once: the count starts again', () => {
    const { crash } = setup();
    for (let i = 0; i < 5; i++) crash();
    expect(safe()).toEqual([false, false, true, false, true, false]);
  });

  it('a crash within 2 s of `ready` counts as one while loading', () => {
    const { crash } = setup();
    runs(1999);
    crash();
    runs(1999);
    crash();
    expect(safe()).toEqual([false, false, true]);
  });

  it('a crash 2 s after `ready` clears the count', () => {
    const { crash } = setup();
    crash();
    runs(2000);
    crash();
    crash();
    expect(safe()).toEqual([false, false, false, false]);
    crash();
    expect(safe()).toEqual([false, false, false, false, true]);
  });
});

it('after a contracts error, a call made later rejects at once and no bus starts', async () => {
  const { c, failed } = setup();
  bus.say({ v: 1, t: 'error', p: { message: 'broken', fatal: true, code: 'contracts_failed' } });
  expect(failed).toHaveLength(1);
  expect(c.state).toBe('failed');
  const results: CallResult[] = [];
  void c.publish('count.v1', undefined, 1).then((r) => results.push(r));
  void c.request('count.v1', undefined, 1, { timeoutMs: 1000 }).result.then((r) => results.push(r));
  void c.drop('count.v1', false).then((r) => results.push(r));
  await Promise.resolve();
  await Promise.resolve();
  expect(results.map((r) => (r.ok ? 'ok' : r.error.code))).toEqual([
    'bus_unavailable',
    'bus_unavailable',
    'bus_unavailable',
  ]);
  vi.advanceTimersByTime(1000);
  expect(boots).toHaveLength(1);
});

/** Runs `act` in the `abort` listener of a kernel.respond handler, as its bus dies. */
async function asTheBusDies(c: BusController, act: () => void): Promise<void> {
  await new Promise<void>((running) => {
    const send = vi.spyOn(bus, 'postMessage');
    c.respond('count.v1', (_value, signal) => {
      signal.addEventListener('abort', act);
      running();
      return new Promise(noop);
    });
    const attach = send.mock.calls.map(([m]) => m).find((m) => m.t === 'attach');
    if (attach?.t !== 'attach') throw new Error('the responder was not attached');
    const req = { from: 'x', id: 'r' };
    attach.p.port.postMessage({
      v: 1,
      t: 'deliver',
      p: {
        topic: 'count.v1',
        seq: 1,
        records: [{ offset: 0, value: 1, ts: 0, producer: 'x', req }],
      },
    } satisfies BusToIsolate);
  });
}

it('a request cancelled in an `abort` listener as the bus dies is not sent to the next bus', async () => {
  const { c, crash } = setup();
  // On a topic without a responder here, which would hold it back.
  const call = c.request('saved.v1', undefined, 1, { timeoutMs: 1000 });
  await asTheBusDies(c, () => call.cancel());
  expect(got).toContain('request');
  crash();
  expect(boots).toHaveLength(2);
  expect(got).not.toContain('request');
});

it('a publish and a request made in an `abort` listener as the bus dies reach the next bus once each', async () => {
  const { c, crash } = setup();
  await asTheBusDies(c, () => {
    void c.publish('saved.v1', undefined, 1);
    c.request('saved.v1', undefined, 1, { timeoutMs: 1000 });
  });
  crash();
  expect(got.filter((m) => m === 'publish')).toHaveLength(1);
  expect(got.filter((m) => m === 'request')).toHaveLength(1);
});

it('what a getter of the `delivery` config takes back as the next bus is told to start is not sent to it', () => {
  let act = noop;
  const { c } = setup({}, 20, {
    get windowMs() {
      act();
      return 10;
    },
  });
  c.crash();
  const call = c.request('saved.v1', undefined, 1, { timeoutMs: 1000 });
  for (const id of ['A', 'B']) c.connect(id, { publish: [], subscribe: [] });
  void c.publish('saved.v1', undefined, 1);
  act = () => {
    act = noop;
    call.cancel();
    c.detach('A');
  };
  vi.advanceTimersByTime(20);
  expect(got).toEqual(['boot', 'attach B', 'publish']);
});

it('an isolate that a listener ends or connects during the reconnection is not connected again', () => {
  const again: string[] = [];
  const { c, crash } = setup({
    reattach: (id) => {
      again.push(id);
      if (id !== 'A') return;
      c.detach('B');
      c.detach('C');
      c.connect('C', { publish: [], subscribe: [] });
    },
  });
  for (const id of ['A', 'B', 'C', 'D']) c.connect(id, { publish: [], subscribe: [] });
  crash();
  expect(again).toEqual(['A', 'D']);
  expect(got.filter((m) => m.startsWith('attach'))).toEqual(['attach C']);
});

it('waiting drops and reads take no room from publishes', async () => {
  const { c } = setup();
  c.crash();
  for (let i = 0; i < 3; i++) {
    void c.drop('count.v1', false);
    void c.read('count.v1', 1);
  }
  const settled = vi.fn();
  for (let i = 0; i < 3; i++) void c.publish('count.v1', undefined, i).then(settled);
  await Promise.resolve();
  await Promise.resolve();
  expect(settled).not.toHaveBeenCalled();
});

it('no bus starts after the controller was destroyed in a `crash` listener', () => {
  const { c, crash } = setup({ crash: () => c.destroy() });
  crash();
  vi.advanceTimersByTime(1000);
  expect(boots).toHaveLength(1);
});

it.each([
  ['at its first crash', 0],
  ['after two restarts', 2],
])(
  'a bus that fails for good %s: every pool worker has its port before the connection of the watches is closed',
  async (_, restarts) => {
    vi.spyOn(console, 'error').mockImplementation(noop);
    const { c, crash } = setup({}, restarts);
    c.watch('count.v1', noop);
    // The watch code loads first.
    while (!got.includes('attach isoloop:host:watch'))
      // oxlint-disable-next-line no-await-in-loop -- a poll
      await new Promise((r) => realSetTimeout(r, 5));
    const log: string[] = [];
    for (const pool of ['p', 'q']) c.connectHub(pool, () => log.push(`hub ${pool}`));
    for (let i = 0; i < restarts; i++) crash();
    log.length = 0;
    vi.spyOn(MessagePort.prototype, 'close').mockImplementation(() => log.push('closed'));
    c.crash();
    expect(log).toEqual(['hub p', 'hub q', 'closed']);
  },
);
