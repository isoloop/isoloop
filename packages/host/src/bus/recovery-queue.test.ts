// What the host sends to the next bus worker after a crash (ADR 0007, decision
// 4): stand-in buses, with each message logged where the host sends it.
import type { HostToBus } from '@isoloop/protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';
import list from '../__fixtures__/contracts';
import { DEFAULT_SUPERVISOR_CONFIG } from '../supervisor/machine';
import { createBusController } from './controller';
import type { BusController } from './controller-types';

/** The stand-in bus sends whoever subscribes to this topic one request. */
const ASKED = 'asked.v1';
/**
 * Boots, answers a call whose value is `answered`, and leaves every other call
 * open. It delivers a request to a subscriber of `ASKED`.
 */
const standIn = URL.createObjectURL(
  new Blob(
    [
      `self.addEventListener('message', ({ data: m }) => {
        if (m?.t === 'boot') self.postMessage({ v: 1, t: 'ready', p: {} });
        if (m?.p?.value === 'answered')
          self.postMessage({ v: 1, t: 'result', re: m.id, p: { ok: true, value: null } });
        if (m?.t !== 'attach') return;
        const { port } = m.p;
        port.onmessage = ({ data: s }) => {
          if (s.t !== 'subscribe' || s.p.topic !== '${ASKED}') return;
          const req = { from: 'host', id: 'r0' };
          const records = [{ offset: 0, value: 0, ts: 0, producer: 'host', req }];
          port.postMessage({ v: 1, t: 'deliver', p: { topic: s.p.topic, records, seq: 1 } });
        };
      });`,
    ],
    { type: 'text/javascript' },
  ),
);

const noop = (): void => {};
const controllers: BusController[] = [];
afterEach(() => {
  for (const c of controllers.splice(0)) c.destroy();
  vi.unstubAllGlobals();
});

const LONG = { timeout: 10_000 };
const TOPIC = 'count.v1';
const ALL = { publish: ['*'], subscribe: ['*'] };

/** A controller whose first bus is ready. */
async function setup() {
  /** What each bus worker was sent, the first bus first. */
  const sent: HostToBus[][] = [];
  vi.stubGlobal(
    'Worker',
    class extends Worker {
      readonly #sent: HostToBus[] = [];
      constructor(url: string | URL, o?: WorkerOptions) {
        super(url, o);
        sent.push(this.#sent);
      }
      override postMessage(msg: HostToBus, o?: Transferable[] | StructuredSerializeOptions): void {
        this.#sent.push(msg);
        super.postMessage(msg, Array.isArray(o) ? { transfer: o } : o);
      }
    },
  );
  let ready = 0;
  const bus = createBusController({
    workerUrl: standIn,
    contracts: { url: 'about:blank', list },
    heartbeatMs: 100,
    supervisor: {
      ...DEFAULT_SUPERVISOR_CONFIG,
      backoff: { initialMs: 20, factor: 1, maxMs: 20 },
    },
    dev: false,
    events: {
      ready: () => ready++,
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
    },
  });
  controllers.push(bus);
  await vi.waitUntil(() => ready === 1, LONG);
  return {
    bus,
    sent,
    /** Resolves once the `n`th bus is ready: by then it was sent all that waited for it. */
    started: (n: number): Promise<boolean> => vi.waitUntil(() => ready === n, LONG),
  };
}

type Call = Extract<HostToBus, { t: 'publish' | 'request' }>;
const callsIn = (sent: HostToBus[] | undefined): Call[] =>
  (sent ?? []).filter((m): m is Call => m.t === 'publish' || m.t === 'request');
const values = (calls: Call[]): string[] => calls.map((m) => `${m.t} ${String(m.p.value)}`);

describe('calls the next bus gets after a crash', () => {
  it('those the old bus never answered go first, in their order, then those made while no bus ran', async () => {
    const { bus, sent, started } = await setup();
    // Neither settles unless its value is `answered`, so none of the others is awaited.
    const publish = (value: string) => bus.publish(TOPIC, undefined, value);
    const request = (value: string) =>
      bus.request(TOPIC, undefined, value, { timeoutMs: 60_000 }).result;

    void publish('a');
    await publish('answered');
    void request('b');
    void publish('c');
    bus.crash();
    void request('d');
    void publish('e');
    await started(2);
    expect(values(callsIn(sent[1]))).toEqual([
      'publish a',
      'request b',
      'publish c',
      'request d',
      'publish e',
    ]);
    // Sent again as they were: the bus knows one it already wrote by its epoch and seq.
    expect(callsIn(sent[1]).slice(0, 3)).toEqual(
      callsIn(sent[0]).filter((m) => m.p.value !== 'answered'),
    );

    // The same once more: the second bus answered none of the five.
    void publish('f');
    bus.crash();
    void publish('g');
    await started(3);
    expect(callsIn(sent[2]).slice(0, 6)).toEqual(callsIn(sent[1]));
    expect(values(callsIn(sent[2])).slice(5)).toEqual(['publish f', 'publish g']);
  });

  it('one made in an `abort` listener as the bus dies goes ahead of those it never answered', async () => {
    const { bus, sent, started } = await setup();
    const publish = (value: string) => bus.publish(TOPIC, undefined, value);
    let running = false;
    bus.respond(ASKED, (_r, signal) => {
      running = true;
      signal.addEventListener('abort', () => void publish('from the listener'));
      return new Promise(noop);
    });
    await vi.waitUntil(() => running, LONG);
    void publish('a');
    void bus.request(TOPIC, undefined, 'b', { timeoutMs: 60_000 }).result;
    bus.crash();
    void publish('c');
    await started(2);
    expect(values(callsIn(sent[1]))).toEqual([
      'publish from the listener',
      'publish a',
      'request b',
      'publish c',
    ]);
  });
});

describe('an isolate connected and gone again while no bus runs', () => {
  it.each([
    ['stopped', {}, []],
    // The next bus still has to watch for the record that wakes it.
    ['suspended', { wake: true, suspended: true }, ['detach']],
  ])('%s: the next bus is not told to attach it', async (_name, how, want) => {
    const { bus, sent, started } = await setup();
    bus.crash();
    bus.connect('gone', ALL);
    bus.connect('stays', ALL);
    bus.detach('gone', how);
    await started(2);
    const about = (id: string): string[] =>
      (sent[1] ?? []).flatMap((m) => ('isolateId' in m.p && m.p.isolateId === id ? [m.t] : []));
    expect(about('stays')).toEqual(['attach']);
    expect(about('gone')).toEqual(want);
  });
});

describe('after a second bus restart', () => {
  // A message sent to a worker that is gone is lost without an error.
  it.each<[string, (bus: BusController) => unknown, HostToBus['t']]>([
    ['connect', (bus) => bus.connect('new', ALL), 'attach'],
    ['connectHub', (bus) => bus.connectHub('pool', noop), 'attach'],
    ['detach', (bus) => bus.detach('X'), 'detach'],
    ['forget', (bus) => bus.forget('asleep'), 'detach'],
    ['publish', (bus) => bus.publish(TOPIC, undefined, 1), 'publish'],
    ['request', (bus) => bus.request(TOPIC, undefined, 1, { timeoutMs: 1000 }), 'request'],
    ['drop', (bus) => bus.drop('old.v1', false), 'drop'],
    ['subscribe', (bus) => bus.subscribe({ topic: TOPIC, from: 'latest', fn: noop }), 'attach'],
    ['respond', (bus) => bus.respond(TOPIC, noop), 'attach'],
    ['tap', (bus) => bus.tap({ topics: ['*'] }, noop), 'tap'],
    ['read', (bus) => bus.read(TOPIC, 1), 'read'],
    ['flush', (bus) => bus.flush(), 'flush'],
  ])('%s goes to the live bus worker, and only there', async (_name, act, type) => {
    const { bus, sent, started } = await setup();
    bus.crash();
    await started(2);
    bus.crash();
    await started(3);
    bus.connect('X', ALL);
    const before = sent.map((s) => s.length);
    act(bus);
    expect(sent.map((s, i) => s.slice(before[i]).map((m) => m.t))).toEqual([[], [], [type]]);
  });
});
