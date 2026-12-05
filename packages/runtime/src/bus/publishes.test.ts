// Publish batching in the bus client (ADR 0028, decision 1): the publishes made
// in one microtask go out as one `publishes`, answered by one `results`.
import { BusError, type BusToIsolate, type IsolateToBus, type TopicRef } from '@isoloop/protocol';
import { describe, expect, it, vi } from 'vitest';
import { createBusClient } from './bus-client';

const nums: TopicRef<number, number, number, number> = {
  name: 'nums.v1',
  schema: { '~standard': {} },
};

function fakeBus() {
  const { port1, port2 } = new MessageChannel();
  const got: IsolateToBus[] = [];
  port1.addEventListener('message', (e: MessageEvent<IsolateToBus>) => got.push(e.data));
  port1.start();
  const send = (m: BusToIsolate): void => port1.postMessage(m);
  return { port: port2, got, send };
}

const ok = { ok: true, value: null } as const;

describe('publish batching', () => {
  it('sends the publishes of one microtask as one publishes, in order', async () => {
    const bus = fakeBus();
    const { client } = createBusClient(bus.port, { epoch: 5 });
    const all = [1, 2, 3].map((v) => client.publish(nums, v, v === 2 ? { key: 'k' } : {}));
    await vi.waitUntil(() => bus.got.length === 1);
    const [msg] = bus.got;
    if (msg?.t !== 'publishes') throw new Error(`expected publishes, got ${msg?.t}`);
    expect(msg.p.records.map(({ id: _id, ...r }) => r)).toEqual([
      { topic: 'nums.v1', value: 1, epoch: 5, seq: 1 },
      { topic: 'nums.v1', key: 'k', value: 2, epoch: 5, seq: 2 },
      { topic: 'nums.v1', value: 3, epoch: 5, seq: 3 },
    ]);
    bus.send({
      v: 1,
      t: 'results',
      p: { results: msg.p.records.map((r) => ({ re: r.id, p: ok })) },
    });
    await expect(Promise.all(all)).resolves.toEqual([undefined, undefined, undefined]);
  });

  it('sends a lone publish as a publish', async () => {
    const bus = fakeBus();
    const { client } = createBusClient(bus.port);
    void client.publish(nums, 1);
    await vi.waitUntil(() => bus.got.length === 1);
    expect(bus.got[0]?.t).toBe('publish');
  });

  it('settles each record on its own: one failure rejects only its publish', async () => {
    const bus = fakeBus();
    const { client } = createBusClient(bus.port);
    const a = client.publish(nums, 1);
    const b = client.publish(nums, 2);
    await vi.waitUntil(() => bus.got.length === 1);
    const [msg] = bus.got;
    if (msg?.t !== 'publishes') throw new Error('expected publishes');
    const [ra, rb] = msg.p.records;
    bus.send({
      v: 1,
      t: 'results',
      p: {
        results: [
          { re: ra?.id ?? '', p: ok },
          { re: rb?.id ?? '', p: { ok: false, error: { code: 'invalid', message: 'no' } } },
        ],
      },
    });
    await expect(a).resolves.toBeUndefined();
    await expect(b).rejects.toBeInstanceOf(BusError);
  });

  it('sends held publishes before anything sent after them, so order holds', async () => {
    const bus = fakeBus();
    const { client } = createBusClient(bus.port);
    void client.publish(nums, 1);
    void client.publish(nums, 2);
    void client.request(nums, 3).catch(() => {});
    void client.publish(nums, 4);
    await vi.waitUntil(() => bus.got.length === 3);
    expect(bus.got.map((m) => m.t)).toEqual(['publishes', 'request', 'publish']);
  });

  it('settles records answered one by one with result, as before boot', async () => {
    const bus = fakeBus();
    const { client } = createBusClient(bus.port);
    const a = client.publish(nums, 1);
    const b = client.publish(nums, 2);
    await vi.waitUntil(() => bus.got.length === 1);
    const [msg] = bus.got;
    if (msg?.t !== 'publishes') throw new Error('expected publishes');
    for (const r of msg.p.records)
      bus.send({
        v: 1,
        t: 'result',
        re: r.id,
        p: { ok: false, error: { code: 'bus_unavailable', message: 'full' } },
      });
    await expect(a).rejects.toBeInstanceOf(BusError);
    await expect(b).rejects.toBeInstanceOf(BusError);
  });

  it('on reattach before the microtask ends, sends nothing on the old port and each publish once on the new one', async () => {
    const old = fakeBus();
    const handle = createBusClient(old.port, { epoch: 9 });
    void handle.client.publish(nums, 1);
    void handle.client.publish(nums, 2);
    const fresh = fakeBus();
    handle.reattach(fresh.port);
    await vi.waitUntil(() => fresh.got.length === 2);
    await new Promise((r) => setTimeout(r, 20));
    expect(old.got).toEqual([]);
    expect(fresh.got.map((m) => [m.t, 'seq' in m.p ? m.p.seq : undefined])).toEqual([
      ['publish', 1],
      ['publish', 2],
    ]);
  });
});
