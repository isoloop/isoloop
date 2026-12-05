// M5b spike (prototype A): `batchPublish` sends the publishes of one
// microtask as one `publishes` message, answered by one `results`.
import type { BusToIsolate, IsolateToBus, TopicRef } from '@isoloop/protocol';
import { describe, expect, it, vi } from 'vitest';
import { createBusClient } from './bus-client';

const t = <T>(name: string): TopicRef<T, T, T, T> => ({ name, schema: { '~standard': {} } });
const nums = t<number>('nums.v1');

function fakeBus() {
  const { port1, port2 } = new MessageChannel();
  const got: IsolateToBus[] = [];
  port1.addEventListener('message', (e: MessageEvent<IsolateToBus>) => got.push(e.data));
  port1.start();
  const send = (m: BusToIsolate): void => port1.postMessage(m);
  const next = <K extends IsolateToBus['t']>(k: K) =>
    vi.waitUntil(() => got.find((m): m is Extract<IsolateToBus, { t: K }> => m.t === k));
  return { port: port2, got, send, next };
}

describe('batchPublish (M5b prototype A)', () => {
  it('sends one microtask of publishes as one message and settles each from results', async () => {
    const bus = fakeBus();
    const { client } = createBusClient(bus.port, { epoch: 7, batchPublish: true });
    const a = client.publish(nums, 1, { key: 'k' });
    const b = client.publish(nums, 2, { key: 'k' });
    const c = client.publish(nums, 3);
    const sent = await bus.next('publishes');
    expect(bus.got.filter((m) => m.t === 'publish')).toEqual([]);
    expect(sent.p.records.map((r) => [r.key, r.value, r.epoch, r.seq])).toEqual([
      ['k', 1, 7, 1],
      ['k', 2, 7, 2],
      [undefined, 3, 7, 3],
    ]);
    expect(new Set(sent.p.records.map((r) => r.id)).size).toBe(3);
    const [r1 = '', r2 = '', r3 = ''] = sent.p.records.map((r) => r.id);
    bus.send({
      v: 1,
      t: 'results',
      p: {
        results: [
          { re: r1, p: { ok: true, value: { offset: 0 } } },
          { re: r2, p: { ok: false, error: { code: 'invalid', message: 'no' } } },
          { re: r3, p: { ok: true, value: { offset: 1 } } },
        ],
      },
    });
    await expect(a).resolves.toBeUndefined();
    await expect(b).rejects.toMatchObject({ code: 'invalid' });
    await expect(c).resolves.toBeUndefined();
  });

  it('sends a lone publish in the old shape', async () => {
    const bus = fakeBus();
    const { client } = createBusClient(bus.port, { epoch: 7, batchPublish: true });
    const a = client.publish(nums, 1);
    const sent = await bus.next('publish');
    bus.send({ v: 1, t: 'result', re: sent.id ?? '', p: { ok: true, value: { offset: 0 } } });
    await expect(a).resolves.toBeUndefined();
    expect(bus.got.filter((m) => m.t === 'publishes')).toEqual([]);
  });

  it('keeps send order: held publishes go before a request made after them', async () => {
    const bus = fakeBus();
    const { client } = createBusClient(bus.port, { batchPublish: true });
    void client.publish(nums, 1);
    void client.publish(nums, 2);
    void client.request(nums, 3, { timeoutMs: 50 }).catch(() => {});
    await bus.next('request');
    expect(bus.got.map((m) => m.t)).toEqual(['publishes', 'request']);
  });

  it('counts each held publish against the inbox limit', async () => {
    const bus = fakeBus();
    const { client } = createBusClient(bus.port, { batchPublish: true, inboxLimit: 2 });
    void client.publish(nums, 1);
    void client.publish(nums, 2);
    await expect(client.publish(nums, 3)).rejects.toMatchObject({ code: 'bus_unavailable' });
  });

  it('on reattach, re-sends held publishes once each, in order, as single publishes', async () => {
    const bus = fakeBus();
    const handle = createBusClient(bus.port, { epoch: 7, batchPublish: true });
    void handle.client.publish(nums, 1);
    void handle.client.publish(nums, 2);
    // A bus restart before the microtask ends: nothing went out on the old port.
    const fresh = fakeBus();
    handle.reattach(fresh.port);
    await vi.waitUntil(() => fresh.got.filter((m) => m.t === 'publish').length === 2);
    await new Promise((r) => setTimeout(r, 10));
    expect(fresh.got.map((m) => (m.t === 'publish' ? m.p.seq : m.t))).toEqual([1, 2]);
    expect(bus.got).toEqual([]);
  });
});
