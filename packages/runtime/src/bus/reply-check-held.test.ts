// The first reply the bus receives settles a request, before its `reply`
// check runs (#691): bus clients against a real broker, with a check that
// never finishes.
import type { Grants, TopicRef } from '@isoloop/protocol';
import { describe, expect, it, vi } from 'vitest';
import { Broker } from '../../../bus/src/broker/broker';
import type { BusPort } from '../../../bus/src/broker/connection';
import { contracts, topic, unchecked } from '../../../bus/src/contracts/topic';
import { TsEngine } from '../../../bus/src/engine/ts-engine';
import { createBusClient } from './bus-client';

const all: Grants = { publish: ['*'], subscribe: ['*'] };
let checks = 0;
const askDef = topic('ask.v1', {
  schema: unchecked<string>(),
  // A reply check that never finishes.
  reply: {
    '~standard': {
      version: 1,
      vendor: 'test',
      validate: () => {
        checks++;
        return new Promise<never>(() => {});
      },
    },
  },
  retention: { kind: 'last-n', n: 100 },
});
const ask: TopicRef<string, string, string, string> = {
  name: 'ask.v1',
  schema: { '~standard': {} },
};

function attach(broker: Broker, id: string): MessagePort {
  const { port1, port2 } = new MessageChannel();
  const port: BusPort = {
    post: (m) => port1.postMessage(m),
    onMessage: (h) => {
      port1.addEventListener('message', (e: MessageEvent<unknown>) => h(e.data));
      port1.start();
    },
    close: () => port1.close(),
  };
  broker.attach(id, all, port);
  return port2;
}

describe('a first reply whose reply check never finishes (#691)', () => {
  it('holds the request: the caller times out, and a later valid reply gets already_replied', async () => {
    const broker = new Broker({ contracts: contracts(askDef), engine: new TsEngine() });
    const caller = createBusClient(attach(broker, 'C'));
    const first = createBusClient(attach(broker, 'R1'));
    const second = createBusClient(attach(broker, 'R2'));
    /** How the second responder's reply settled. */
    const fromSecond: Promise<unknown>[] = [];
    first.client.subscribe(ask, (r) => void first.client.reply(r, 'first'), { from: 'committed' });
    let asked = false;
    second.client.subscribe(
      ask,
      async (r) => {
        // Reply once the first responder's reply is being checked.
        await vi.waitUntil(() => checks === 1);
        fromSecond.push(second.client.reply(r, 'second').catch((e: unknown) => e));
        asked = true;
      },
      { from: 'committed' },
    );
    const answer = caller.client.request(ask, 'q', { timeoutMs: 300 });
    await vi.waitUntil(() => asked, { timeout: 1_000 });
    expect(await fromSecond[0]).toMatchObject({ code: 'already_replied' });
    await expect(answer).rejects.toMatchObject({ code: 'timeout' });
    expect(checks).toBe(1);
  });
});
