// Host requests on a topic the host answers, made while no bus runs: when they
// reach the next one.
import { afterEach, describe, expect, it, vi } from 'vitest';
import list, { saved } from '../__fixtures__/respond-contracts';
import {
  CMD,
  HELD,
  LOG,
  type Logged,
  REFUSED,
  TOPIC,
  channels,
  cleanUp,
  scriptedBus,
  setup,
  tick,
} from '../../test/scripted-bus';
import { BusError, createKernel } from '../index';
import type { BusController } from './controller-types';

afterEach(cleanUp);

const answer = (): unknown => ({ n: 0, by: 'host' });
const ask = (c: BusController, topic: string, n: number) =>
  c.request(topic, undefined, { n }, { timeoutMs: 5000 });
/** The values of the requests on `topic` the stand-in bus got, in order. */
const requestsOn = (log: Logged[], topic: string): unknown[] =>
  log.filter((l) => l.t === 'request' && l.p?.topic === topic).map((l) => l.p?.value);
const subscribed = (log: Logged[], topic: string, times: number): Promise<unknown> =>
  vi.waitUntil(
    () => log.filter((l) => l.t === 'subscribe' && l.p?.topic === topic).length === times,
  );

/** A responder on `topic` whose bus has crashed; the next one isn't started yet. */
async function afterCrash(topic: string) {
  const s = await setup();
  const off = s.c.respond(topic, answer);
  await subscribed(s.log, topic, 1);
  s.release();
  await tick();
  s.c.crash();
  return { ...s, off };
}

describe('BusController.respond: host requests made while no bus runs', () => {
  it('they wait for the subscribe on the new bus and go out in order; one on another topic goes out at once', async () => {
    const { c, log, release } = await afterCrash(HELD);
    void ask(c, HELD, 1).result;
    void ask(c, HELD, 2).result;
    void ask(c, TOPIC, 3).result;
    await subscribed(log, HELD, 2);
    // Made once the new bus is up: behind the two that were queued.
    void ask(c, HELD, 4).result;
    await vi.waitUntil(() => requestsOn(log, TOPIC).length === 1);
    await tick();
    expect(requestsOn(log, HELD)).toEqual([]);
    release();
    await vi.waitUntil(() => requestsOn(log, HELD).length === 3);
    await tick();
    expect(requestsOn(log, HELD)).toEqual([{ n: 1 }, { n: 2 }, { n: 4 }]);
  });

  it("a request made when the first bus worker can't start waits for the subscribe on the next one", async () => {
    const Real = globalThis.Worker;
    let made = 0;
    vi.stubGlobal(
      'Worker',
      class extends Real {
        constructor(url: string | URL, options?: WorkerOptions) {
          if (made++ === 0) throw new Error('no worker');
          super(url, options);
        }
      },
    );
    const { log, release } = await setup({
      before: (c) => {
        c.respond(HELD, answer);
        void ask(c, HELD, 1).result;
      },
    });
    await subscribed(log, HELD, 1);
    await tick();
    expect(requestsOn(log, HELD)).toEqual([]);
    release();
    await vi.waitUntil(() => requestsOn(log, HELD).length === 1);
  });

  it('one held through a second crash is sent once, after the third bus confirms the subscribe', async () => {
    const { c, log, release } = await afterCrash(HELD);
    void ask(c, HELD, 1).result;
    await subscribed(log, HELD, 2);
    c.crash();
    await subscribed(log, HELD, 3);
    await tick();
    expect(requestsOn(log, HELD)).toEqual([]);
    release();
    await vi.waitUntil(() => requestsOn(log, HELD).length === 1);
    await tick();
    expect(requestsOn(log, HELD)).toHaveLength(1);
  });

  it('one made in an `abort` listener as the bus dies reaches the next bus, also for a responder still subscribing (#864)', async () => {
    const { c, log, deliver, connId, release } = await setup();
    let running = false;
    // Added first, so it's aborted first.
    c.respond(TOPIC, (_r, signal) => {
      running = true;
      signal.addEventListener('abort', () => void ask(c, HELD, 1).result);
      return new Promise(() => {}); // never answers
    });
    c.respond(HELD, answer);
    await subscribed(log, HELD, 1);
    const req = { from: 'X', id: 'r1' };
    deliver(await connId(), 1, [{ offset: 0, value: { n: 0 }, ts: 0, producer: 'X', req }]);
    await vi.waitUntil(() => running);
    c.crash();
    await subscribed(log, HELD, 2);
    await tick();
    expect(requestsOn(log, HELD)).toEqual([]);
    release();
    await vi.waitUntil(() => requestsOn(log, HELD).length > 0);
    await tick();
    expect(requestsOn(log, HELD)).toEqual([{ n: 1 }]);
  });

  it('one cancelled before the subscribe is confirmed is never sent, whether it was queued or re-sent', async () => {
    const { c, log, release } = await setup();
    c.respond(HELD, answer);
    await subscribed(log, HELD, 1);
    const resent = ask(c, HELD, 1);
    c.crash();
    const queued = ask(c, HELD, 2);
    void ask(c, HELD, 3).result;
    await subscribed(log, HELD, 2);
    resent.cancel();
    queued.cancel();
    release();
    await vi.waitUntil(() => requestsOn(log, HELD).length > 0);
    await tick();
    expect(requestsOn(log, HELD)).toEqual([{ n: 3 }]);
  });

  it('kernel.request: the timeout runs from the call, and one that ran out while it waited is never sent', async () => {
    const log: Logged[] = [];
    const ch = new BroadcastChannel(LOG);
    ch.addEventListener('message', (e: MessageEvent<Logged>) => log.push(e.data));
    const cmd = new BroadcastChannel(CMD);
    channels.push(ch, cmd);
    const kernel = createKernel({
      contracts: { url: 'about:blank', list },
      workers: { bus: scriptedBus, isolateBootstrap: 'about:blank' },
      supervisor: { backoff: { initialMs: 20 } },
    });
    try {
      kernel.respond(saved, () => ({ n: 0, by: 'host' }));
      await subscribed(log, HELD, 1);
      kernel.debug.crashBus();
      const call = kernel.request(saved, { n: 1 }, { timeoutMs: 500 }).then(
        () => 'answered',
        (e: unknown) => (e instanceof BusError ? e.code : e),
      );
      await subscribed(log, HELD, 2);
      expect(await call).toBe('timeout');
      expect(requestsOn(log, HELD)).toEqual([]);
      cmd.postMessage({ release: true });
      await tick();
      expect(requestsOn(log, HELD)).toEqual([]);
    } finally {
      await kernel.destroy();
    }
  });

  it('off() before the new bus confirms the subscribe sends them in order, once', async () => {
    const { c, log, release, off } = await afterCrash(HELD);
    void ask(c, HELD, 1).result;
    void ask(c, HELD, 2).result;
    await subscribed(log, HELD, 2);
    await tick();
    expect(requestsOn(log, HELD)).toEqual([]);
    off();
    await vi.waitUntil(() => requestsOn(log, HELD).length === 2);
    release();
    await tick();
    expect(requestsOn(log, HELD)).toEqual([{ n: 1 }, { n: 2 }]);
  });

  it('a subscribe the new bus refuses sends them in order', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { c, log, release } = await afterCrash(REFUSED);
    error.mockClear();
    void ask(c, REFUSED, 1).result;
    void ask(c, REFUSED, 2).result;
    await subscribed(log, REFUSED, 2);
    await tick();
    expect(requestsOn(log, REFUSED)).toEqual([]);
    release();
    await vi.waitUntil(() => requestsOn(log, REFUSED).length === 2);
    expect(requestsOn(log, REFUSED)).toEqual([{ n: 1 }, { n: 2 }]);
    expect(error).toHaveBeenCalledTimes(1);
  });
});
