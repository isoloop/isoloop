// A reply to a request from before a bus restart (#662): the bus clients of
// three isolates against a real broker, which crashes while the responder is
// answering.
import type { Grants, TopicRef } from '@isoloop/protocol';
import { describe, expect, it, vi } from 'vitest';
import { Broker } from '../../../bus/src/broker/broker';
import type { BusPort } from '../../../bus/src/broker/connection';
import { contracts, topic, unchecked } from '../../../bus/src/contracts/topic';
import { TsEngine } from '../../../bus/src/engine/ts-engine';
import { createBusClient } from './bus-client';

const all: Grants = { publish: ['*'], subscribe: ['*'] };
const askDef = topic('ask.v1', {
  schema: unchecked<string>(),
  reply: unchecked<string>(),
  retention: { kind: 'last-n', n: 100 },
});
const ask: TopicRef<string, string, string, string> = {
  name: 'ask.v1',
  schema: { '~standard': {} },
};

/** A bus with a memory topic; `crash` stops it reading or sending anything. */
function bus() {
  const engine = new TsEngine();
  const broker = new Broker({ contracts: contracts(askDef), engine });
  const deliveries = new Map<string, number>();
  let up = true;
  /** The isolate's end of a new connection. */
  const attach = (id: string, reattach = false): MessagePort => {
    const { port1, port2 } = new MessageChannel();
    const port: BusPort = {
      post: (m) => {
        if (!up) return;
        if (m.t === 'deliver') deliveries.set(id, (deliveries.get(id) ?? 0) + 1);
        port1.postMessage(m);
      },
      onMessage: (h) => {
        port1.addEventListener('message', (e: MessageEvent<unknown>) => {
          if (up) h(e.data);
        });
        port1.start();
      },
      close: () => port1.close(),
    };
    broker.attach(id, all, port, { reattach });
    return port2;
  };
  return {
    attach,
    crash: () => (up = false),
    requests: () => engine.head('ask.v1'),
    deliveries: (id: string) => deliveries.get(id) ?? 0,
  };
}

/**
 * A asks B on the old bus, which crashes as B starts on it. On the new bus,
 * which numbers ask.v1 from 0 again, C asks first, at offset 0, and B's
 * subscription takes C's request. A's request is re-sent last.
 * `answered` is when B answers A: `before`, its reply already sent when the
 * bus crashed, or `after`, its handler still working once B has reattached.
 */
async function restartWhileAnswering(answered: 'before' | 'after') {
  const old = bus();
  const a = createBusClient(old.attach('A'));
  const b = createBusClient(old.attach('B'));
  const c = createBusClient(old.attach('C'));

  const asked: string[] = [];
  /** B's `reply` calls, in order: to A on the old bus, then to C and A on the new one. */
  const replies: Promise<void>[] = [];
  let release: (() => void) | undefined;
  const working = new Promise<void>((r) => {
    release = r;
  });
  b.client.subscribe(
    ask,
    async (r) => {
      asked.push(r.value);
      if (asked.length === 1) {
        old.crash();
        if (answered === 'after') await working;
      }
      const reply = b.client.reply(r, `answer to ${r.value}`);
      replies.push(reply);
      // The test checks how each settled; the handler goes on either way.
      await Promise.allSettled([reply]);
    },
    { from: 'committed' },
  );
  const fromA = a.client.request(ask, 'A', { timeoutMs: 2_000 });
  await vi.waitUntil(() => asked.length === 1);

  const fresh = bus();
  c.reattach(fresh.attach('C', true));
  const fromC = c.client.request(ask, 'C', { timeoutMs: 2_000 });
  await vi.waitUntil(() => fresh.requests() === 1);
  b.reattach(fresh.attach('B', true));
  await vi.waitUntil(() => fresh.deliveries('B') === 1);
  release?.();
  await vi.waitUntil(() => asked.length === 2);
  a.reattach(fresh.attach('A', true));
  return { fromA, fromC, asked, replies };
}

const fulfilled = { status: 'fulfilled', value: undefined };

describe('a reply to a request from before a bus restart (#662)', () => {
  it('sent before the crash, never answers another request at its offset on the new bus', async () => {
    const { fromA, fromC, asked, replies } = await restartWhileAnswering('before');
    await expect(fromC).resolves.toBe('answer to C');
    // A's request, re-sent, is delivered again and answered.
    await expect(fromA).resolves.toBe('answer to A');
    expect(asked).toEqual(['A', 'C', 'A']);
    // The dropped reply resolves with no error, as do the two the new bus took.
    expect(await Promise.allSettled(replies)).toEqual([fulfilled, fulfilled, fulfilled]);
  });

  it('made after the reattach, never answers another request at its offset on the new bus', async () => {
    const { fromA, fromC, asked, replies } = await restartWhileAnswering('after');
    await expect(fromC).resolves.toBe('answer to C');
    await expect(fromA).resolves.toBe('answer to A');
    expect(asked).toEqual(['A', 'C', 'A']);
    expect(await Promise.allSettled(replies)).toEqual([fulfilled, fulfilled, fulfilled]);
  });
});
