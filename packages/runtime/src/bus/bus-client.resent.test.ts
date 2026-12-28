import type { BusToIsolate, IsolateToBus, TopicRef } from '@isoloop/protocol';
import { describe, expect, it, vi } from 'vitest';
import { createBusClient, type BusClientOptions } from './bus-client';

// What the client tells the next bus about each subscription after a restart
// (ADR 0007, step 3): `resent`, whether it was running or is new.

const topic = (name: string): TopicRef<number, number, number, number> => ({
  name,
  schema: { '~standard': {} },
});
const nums = topic('nums.v1');
const other = topic('other.v1');

/** A bus end the test drives by hand. */
function fakeBus() {
  const { port1, port2 } = new MessageChannel();
  const got: IsolateToBus[] = [];
  port1.addEventListener('message', (e: MessageEvent<IsolateToBus>) => got.push(e.data));
  port1.start();
  const subscribes = () => got.filter((m) => m.t === 'subscribe');
  return {
    port: port2,
    /** What each subscribe said, in order, once `n` have come. */
    async said(n: number) {
      await vi.waitUntil(() => subscribes().length >= n);
      return subscribes().map((m) => [m.p.topic, m.p.from, m.p.resent]);
    },
    /** Answers every subscribe it got, and waits until the client has the answers. */
    async answer(ok = true) {
      for (const m of subscribes()) {
        const p = ok
          ? ({ ok, value: null } as const)
          : ({ ok, error: { code: 'forbidden', message: 'no' } } as const);
        port1.postMessage({ v: 1, t: 'result', re: m.id ?? '', p } satisfies BusToIsolate);
      }
      await new Promise((r) => setTimeout(r, 20));
    },
  };
}

const setup = (o?: BusClientOptions) => {
  const first = fakeBus();
  const handle = createBusClient(first.port, o);
  const restart = () => {
    const next = fakeBus();
    handle.reattach(next.port);
    return next;
  };
  return { client: handle.client, first, restart };
};

describe('after a bus restart, a subscription', () => {
  it.each([undefined, 'latest', 'earliest', 'committed'] as const)(
    'from %s that a bus had answered is sent as running, also when the next one never answers',
    async (from) => {
      const { client, first, restart } = setup();
      client.subscribe(nums, () => {}, from ? { from } : {});
      expect(await first.said(1)).toEqual([['nums.v1', from ?? 'latest', false]]);
      await first.answer();
      const running = [['nums.v1', from ?? 'latest', true]];
      expect(await restart().said(1)).toEqual(running);
      expect(await restart().said(1)).toEqual(running);
    },
  );

  // Whether the old bus had it can't be known: the choice that never starts later.
  it.each([
    [undefined, true],
    ['latest', true],
    ['committed', true],
    ['earliest', false],
  ] as const)(
    'from %s with no answer seen is sent with resent: %s, after two restarts too',
    async (from, resent) => {
      const { client, restart } = setup();
      client.subscribe(nums, () => {}, from ? { from } : {});
      const want = [['nums.v1', from ?? 'latest', resent]];
      expect(await restart().said(1)).toEqual(want);
      expect(await restart().said(1)).toEqual(want);
    },
  );

  it('whose answer is still queued on the old port is sent as running, and once', async () => {
    const { client, first, restart } = setup();
    client.subscribe(nums, () => {});
    await first.said(1);
    const answered = first.answer();
    const next = restart();
    await answered;
    expect(await next.said(1)).toEqual([['nums.v1', 'latest', true]]);
  });

  it('first made after the new port came is new', async () => {
    const { client, restart } = setup();
    const next = restart();
    client.subscribe(nums, () => {});
    expect(await next.said(1)).toEqual([['nums.v1', 'latest', false]]);
  });

  it('a bus refused is new', async () => {
    const { client, first, restart } = setup();
    client.subscribe(nums, () => {});
    await first.said(1);
    await first.answer(false);
    expect(await restart().said(1)).toEqual([['nums.v1', 'latest', false]]);
  });

  it.each([
    ['latest', 'earliest', false],
    ['earliest', 'latest', true],
  ] as const)(
    'from %s, then replaced from %s before an answer, goes by the second one',
    async (one, two, resent) => {
      const { client, first, restart } = setup();
      client.subscribe(nums, () => {}, { from: one });
      client.subscribe(other, () => {});
      await first.said(2);
      await first.answer();
      client.subscribe(nums, () => {}, { from: two });
      expect(await restart().said(2)).toEqual([
        // In the order of the topics' first subscribe.
        ['nums.v1', two, resent],
        ['other.v1', 'latest', true],
      ]);
      const both = setup();
      both.client.subscribe(nums, () => {}, { from: one });
      both.client.subscribe(nums, () => {}, { from: two });
      expect(await both.restart().said(1)).toEqual([['nums.v1', two, resent]]);
    },
  );

  it('from latest of an isolate woken from suspension goes on after its commit', async () => {
    const { client, first, restart } = setup({ wake: true });
    client.subscribe(nums, () => {});
    expect(await first.said(1)).toEqual([['nums.v1', 'committed', false]]);
    const running = [['nums.v1', 'committed', true]];
    const second = restart();
    expect(await second.said(1)).toEqual(running);
    await second.answer();
    expect(await restart().said(1)).toEqual(running);
  });
});
