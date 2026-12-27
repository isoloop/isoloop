import {
  BusError,
  type BusToIsolate,
  type IsolateToBus,
  type TopicRef,
  type TypedRecord,
} from '@isoloop/protocol';
import { describe, expect, it, vi } from 'vitest';
import { createBusClient } from './bus-client';

const t = <T>(name: string): TopicRef<T, T, T, T> => ({ name, schema: { '~standard': {} } });
const nums = t<number>('nums.v1');

/** A bus end the test drives by hand. */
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

const rec = (offset: number) => ({ offset, value: offset * 10, ts: 0, producer: 'A' });

describe('createBusClient', () => {
  it('publish resolves on ok and rejects with a BusError on failure', async () => {
    const bus = fakeBus();
    const { client } = createBusClient(bus.port, { epoch: 7 });
    const ok = client.publish(nums, 1, { key: 'k' });
    const sent = await bus.next('publish');
    expect(sent.p).toEqual({ topic: 'nums.v1', key: 'k', value: 1, epoch: 7, seq: 1 });
    bus.send({ v: 1, t: 'result', re: sent.id ?? '', p: { ok: true, value: { offset: 0 } } });
    await expect(ok).resolves.toBeUndefined();

    bus.got.length = 0;
    const bad = client.publish(nums, 2);
    const sent2 = await bus.next('publish');
    bus.send({
      v: 1,
      t: 'result',
      re: sent2.id ?? '',
      p: {
        ok: false,
        error: { code: 'invalid', message: 'no', issues: [{ message: 'x', path: [] }] },
      },
    });
    await expect(bad).rejects.toBeInstanceOf(BusError);
    await expect(bad).rejects.toMatchObject({ code: 'invalid', issues: [{ message: 'x' }] });
  });

  it('runs handlers in order, commits after each, and calls onReset', async () => {
    const bus = fakeBus();
    // Interval 0: each task that settles a record sends its own commits.
    const { client } = createBusClient(bus.port, { commitIntervalMs: 0 });
    const seen: number[] = [];
    const onReset = vi.fn();
    client.subscribe(
      nums,
      async (r) => {
        await new Promise((res) => setTimeout(res, 5));
        seen.push(r.value);
      },
      { from: 'committed', onReset },
    );
    expect((await bus.next('subscribe')).p).toEqual({
      topic: 'nums.v1',
      from: 'committed',
      resent: false,
    });
    bus.send({ v: 1, t: 'deliver', p: { topic: 'nums.v1', records: [rec(0), rec(1)], seq: 1 } });
    await vi.waitUntil(() => bus.got.filter((m) => m.t === 'commits').length === 2);
    expect(seen).toEqual([0, 10]);
    expect(bus.got.filter((m) => m.t === 'commits').map((m) => m.p)).toEqual([
      // The delivery counts once its last record is settled; before that, its first record.
      { offsets: [{ topic: 'nums.v1', offset: 0, seq: 0, partial: 1 }] },
      { offsets: [{ topic: 'nums.v1', offset: 1, seq: 1 }] },
    ]);
    bus.send({ v: 1, t: 'reset', p: { topic: 'nums.v1', reason: 'bus_restart' } });
    await vi.waitUntil(() => onReset.mock.calls.length === 1);
  });

  it('runs a synchronous handler through a delivery without yielding per record', async () => {
    const bus = fakeBus();
    const { client } = createBusClient(bus.port);
    const seen: number[] = [];
    let atFirstMicrotask: number[] = [];
    client.subscribe(nums, (r) => {
      if (seen.length === 0) queueMicrotask(() => (atFirstMicrotask = [...seen]));
      seen.push(r.value);
    });
    await bus.next('subscribe');
    bus.send({
      v: 1,
      t: 'deliver',
      p: { topic: 'nums.v1', records: [rec(0), rec(1), rec(2)], seq: 1 },
    });
    await vi.waitUntil(() => seen.length === 3);
    // All three ran before the first record's microtask: no await between them.
    expect(atFirstMicrotask).toEqual([0, 10, 20]);
  });

  it('still waits for an async handler, and a synchronous throw stops the commits there', async () => {
    const bus = fakeBus();
    const errors: unknown[] = [];
    const { client } = createBusClient(bus.port, {
      commitIntervalMs: 0,
      onError: (e) => errors.push(e),
    });
    client.subscribe(nums, (r) => {
      if (r.value === 10) throw new Error('boom');
    });
    await bus.next('subscribe');
    bus.send({
      v: 1,
      t: 'deliver',
      p: { topic: 'nums.v1', records: [rec(0), rec(1), rec(2)], seq: 1 },
    });
    await vi.waitUntil(() => errors.length === 1);
    await new Promise((res) => setTimeout(res, 20));
    expect(bus.got.flatMap((m) => (m.t === 'commits' ? m.p.offsets : []))).toEqual([
      { topic: 'nums.v1', offset: 0, seq: 0, partial: 1 },
    ]);
  });

  it('replies on the topic the request record came from', async () => {
    const bus = fakeBus();
    const { client } = createBusClient(bus.port);
    let answered: Promise<void> | undefined;
    client.subscribe(nums, (r) => {
      answered = client.reply(r, r.value + 1);
    });
    bus.send({
      v: 1,
      t: 'deliver',
      p: {
        topic: 'nums.v1',
        records: [{ offset: 4, value: 1, ts: 0, producer: 'A', req: { from: 'A', id: 'q' } }],
        seq: 1,
      },
    });
    const reply = await bus.next('reply');
    expect(reply.p).toEqual({ topic: 'nums.v1', offset: 4, value: 2 });
    bus.send({
      v: 1,
      t: 'result',
      re: reply.id ?? '',
      p: { ok: true, value: { delivered: true } },
    });
    await vi.waitUntil(() => answered !== undefined);
    await expect(answered).resolves.toBeUndefined();
  });

  it('a request with no answer rejects with timeout', async () => {
    const bus = fakeBus();
    const { client } = createBusClient(bus.port);
    await expect(client.request(nums, 1, { timeoutMs: 30 })).rejects.toMatchObject({
      code: 'timeout',
    });
  });

  it('rejects with bus_unavailable past the inbox limit', async () => {
    const bus = fakeBus();
    const { client } = createBusClient(bus.port, { inboxLimit: 2 });
    void client.publish(nums, 1);
    void client.publish(nums, 2);
    await expect(client.publish(nums, 3)).rejects.toMatchObject({
      code: 'bus_unavailable',
      message:
        'Too many bus calls waiting for an answer (limit 2): await publishes or keep fewer in flight',
    });
  });

  it('on reattach, subscribes again and re-sends unanswered publishes in order', async () => {
    const old = fakeBus();
    const handle = createBusClient(old.port, { epoch: 3 });
    handle.client.subscribe(nums, () => {}, { from: 'earliest' });
    const a = handle.client.publish(nums, 1);
    const b = handle.client.publish(nums, 2);
    // Made in one microtask, the two publishes went to the old bus as one `publishes`.
    await vi.waitUntil(() => old.got.length === 2);
    expect(old.got.map((m) => m.t)).toEqual(['subscribe', 'publishes']);

    const fresh = fakeBus();
    handle.reattach(fresh.port);
    await vi.waitUntil(() => fresh.got.length === 3);
    expect(fresh.got.map((m) => [m.t, m.p])).toEqual([
      // The old bus never answered it, so it's still new.
      ['subscribe', { topic: 'nums.v1', from: 'earliest', resent: false }],
      // The same ids as before, so a persistent topic can tell re-sends apart.
      ['publish', { topic: 'nums.v1', value: 1, epoch: 3, seq: 1 }],
      ['publish', { topic: 'nums.v1', value: 2, epoch: 3, seq: 2 }],
    ]);
    for (const m of fresh.got)
      if (m.t === 'publish')
        fresh.send({ v: 1, t: 'result', re: m.id ?? '', p: { ok: true, value: null } });
    await expect(Promise.all([a, b])).resolves.toEqual([undefined, undefined]);
  });

  it('hands over a record twice when the old bus delivered it and never answered its publish', async () => {
    const old = fakeBus();
    const handle = createBusClient(old.port);
    const seen: number[] = [];
    handle.client.subscribe(nums, (r) => {
      seen.push(r.value);
    });
    const published = handle.client.publish(nums, 10);
    const sent = await old.next('publish');
    const deliver: BusToIsolate = {
      v: 1,
      t: 'deliver',
      p: { topic: 'nums.v1', records: [rec(1)], seq: 1 },
    };
    old.send(deliver);
    await vi.waitUntil(() => seen.length === 1);

    const fresh = fakeBus();
    handle.reattach(fresh.port);
    const again = await fresh.next('publish');
    expect(again.p).toEqual(sent.p);
    fresh.send({ v: 1, t: 'reset', p: { topic: 'nums.v1', reason: 'bus_restart' } });
    fresh.send(deliver);
    fresh.send({ v: 1, t: 'result', re: again.id ?? '', p: { ok: true, value: null } });
    await published;
    await vi.waitUntil(() => seen.length === 2);
    expect(seen).toEqual([10, 10]);
  });

  it('on reattach, says which subscriptions a bus had taken', async () => {
    const first = fakeBus();
    const handle = createBusClient(first.port);
    const other = t<number>('other.v1');
    /** What each subscribe on `bus` said; answers them all when `ok` is given. */
    const said = async (bus: ReturnType<typeof fakeBus>, n: number, ok?: boolean) => {
      await vi.waitUntil(() => bus.got.length >= n);
      const subs = bus.got.filter((m) => m.t === 'subscribe');
      const p = ok
        ? ({ ok, value: null } as const)
        : ({ ok: false, error: { code: 'forbidden', message: 'no' } } as const);
      if (ok !== undefined)
        for (const m of subs) bus.send({ v: 1, t: 'result', re: m.id ?? '', p });
      await new Promise((r) => setTimeout(r, 20));
      return subs.map((m) => [m.p.topic, m.p.resent]);
    };
    const restart = () => {
      const next = fakeBus();
      handle.reattach(next.port);
      return next;
    };
    handle.client.subscribe(nums, () => {});
    expect(await said(first, 1)).toEqual([['nums.v1', false]]);
    // Two restarts, and still no bus has answered it.
    expect(await said(restart(), 1)).toEqual([['nums.v1', false]]);
    expect(await said(restart(), 1, false)).toEqual([['nums.v1', false]]);
    // A bus refused it: still new. The next one takes it.
    expect(await said(restart(), 1, true)).toEqual([['nums.v1', false]]);
    const last = restart();
    expect(await said(last, 1)).toEqual([['nums.v1', true]]);
    // Once taken, it stays so, though that bus didn't answer; a new one is new.
    handle.client.subscribe(other, () => {});
    expect(await said(restart(), 2, true)).toEqual([
      ['nums.v1', true],
      ['other.v1', false],
    ]);
    // Subscribing again makes a new subscription.
    handle.client.subscribe(nums, () => {});
    expect(await said(restart(), 2)).toEqual([
      ['nums.v1', false],
      ['other.v1', true],
    ]);
  });

  it('numbers publishes and requests in one sequence, under an epoch new per client', async () => {
    const bus = fakeBus();
    const { client } = createBusClient(bus.port);
    void client.publish(nums, 1);
    void client.request(nums, 2).catch(() => {});
    void client.publish(nums, 3);
    await vi.waitUntil(() => bus.got.length === 3);
    const ids = bus.got.map((m) => ('seq' in m.p ? [m.p.epoch, m.p.seq] : []));
    const epoch = ids[0]?.[0];
    expect(typeof epoch).toBe('number');
    expect(ids).toEqual([
      [epoch, 1],
      [epoch, 2],
      [epoch, 3],
    ]);

    const other = fakeBus();
    const second = createBusClient(other.port);
    void second.client.publish(nums, 1);
    const sent = await other.next('publish');
    expect(sent.p.epoch).not.toBe(epoch);
  });
});

const commitsOf = (got: IsolateToBus[]) =>
  got.flatMap((m) => (m.t === 'commits' ? [m.p.offsets] : []));

describe('combined commits (ADR 0016, decision 1)', () => {
  it('sends the settled offsets together, once per interval', async () => {
    const bus = fakeBus();
    const { client } = createBusClient(bus.port, { commitIntervalMs: 60 });
    client.subscribe(nums, () => {});
    await bus.next('subscribe');
    bus.send({
      v: 1,
      t: 'deliver',
      p: { topic: 'nums.v1', records: [rec(0), rec(1), rec(2)], seq: 1 },
    });
    await new Promise((r) => setTimeout(r, 20));
    expect(commitsOf(bus.got)).toEqual([]);
    await vi.waitUntil(() => commitsOf(bus.got).length === 1);
    expect(commitsOf(bus.got)).toEqual([[{ topic: 'nums.v1', offset: 2, seq: 1 }]]);
  });

  it('sends early at half a subscription’s credit, so it never pauses for the interval', async () => {
    const bus = fakeBus();
    const { client } = createBusClient(bus.port, { commitIntervalMs: 1000, credit: 4 });
    client.subscribe(nums, () => {});
    await bus.next('subscribe');
    bus.send({ v: 1, t: 'deliver', p: { topic: 'nums.v1', records: [0, 1, 2].map(rec), seq: 1 } });
    await vi.waitUntil(() => commitsOf(bus.got).length === 1);
    expect(commitsOf(bus.got)).toEqual([[{ topic: 'nums.v1', offset: 1, seq: 0, partial: 2 }]]);
  });

  it('stops at the record before a handler that throws', async () => {
    const bus = fakeBus();
    const onError = vi.fn();
    const handle = createBusClient(bus.port, { commitIntervalMs: 1000, onError });
    handle.client.subscribe(nums, (r) => {
      if (r.offset === 1) throw new Error('boom');
    });
    await bus.next('subscribe');
    bus.send({ v: 1, t: 'deliver', p: { topic: 'nums.v1', records: [0, 1, 2].map(rec), seq: 1 } });
    await vi.waitUntil(() => onError.mock.calls.length === 1);
    void handle.close();
    await vi.waitUntil(() => commitsOf(bus.got).length === 1);
    expect(commitsOf(bus.got)).toEqual([[{ topic: 'nums.v1', offset: 0, seq: 0, partial: 1 }]]);
  });

  it('close sends what is pending at once: shutdown, for every reason', async () => {
    const bus = fakeBus();
    const handle = createBusClient(bus.port, { commitIntervalMs: 1000 });
    handle.client.subscribe(nums, () => {});
    await bus.next('subscribe');
    bus.send({ v: 1, t: 'deliver', p: { topic: 'nums.v1', records: [rec(5)], seq: 1 } });
    await new Promise((r) => setTimeout(r, 10));
    expect(commitsOf(bus.got)).toEqual([]);
    let closed = false;
    void handle.close().then(() => {
      closed = true;
    });
    const sent = await bus.next('commits');
    expect(sent.p.offsets).toEqual([{ topic: 'nums.v1', offset: 5, seq: 1 }]);
    // It waits for the broker's answer before shutdown goes on to `bye`.
    await new Promise((r) => setTimeout(r, 10));
    expect(closed).toBe(false);
    bus.send({ v: 1, t: 'result', re: sent.id ?? '', p: { ok: true, value: null } });
    await vi.waitUntil(() => closed);
  });

  it('commits before it unsubscribes', async () => {
    const bus = fakeBus();
    const { client } = createBusClient(bus.port, { commitIntervalMs: 1000 });
    const off = client.subscribe(nums, () => {});
    await bus.next('subscribe');
    bus.send({ v: 1, t: 'deliver', p: { topic: 'nums.v1', records: [rec(3)], seq: 1 } });
    await new Promise((r) => setTimeout(r, 10));
    off();
    await bus.next('unsubscribe');
    const order = bus.got.map((m) => m.t).filter((k) => k === 'commits' || k === 'unsubscribe');
    expect(order).toEqual(['commits', 'unsubscribe']);
  });

  it('drops pending commits on a bus restart, then commits again on the new port', async () => {
    const bus = fakeBus();
    const handle = createBusClient(bus.port, { commitIntervalMs: 1000 });
    handle.client.subscribe(nums, () => {});
    await bus.next('subscribe');
    bus.send({ v: 1, t: 'deliver', p: { topic: 'nums.v1', records: [rec(7)], seq: 1 } });
    await new Promise((r) => setTimeout(r, 10));
    const next = fakeBus();
    handle.reattach(next.port);
    await next.next('subscribe');
    // Neither port gets the pending offset 7: the new broker would reject it
    // before the subscription, and the old port is gone (ADR 0016, point 3).
    expect(next.got[0]?.t).toBe('subscribe');
    expect(commitsOf(next.got)).toEqual([]);
    expect(commitsOf(bus.got)).toEqual([]);
    // What the new bus delivers is committed as usual.
    next.send({ v: 1, t: 'deliver', p: { topic: 'nums.v1', records: [rec(5)], seq: 1 } });
    await new Promise((r) => setTimeout(r, 10));
    // close sends what's pending and waits for an answer this fake never gives.
    void handle.close();
    await vi.waitUntil(() => commitsOf(next.got).length === 1);
    expect(commitsOf(next.got)).toEqual([[{ topic: 'nums.v1', offset: 5, seq: 1 }]]);
  });

  it('forgets offsets of a memory topic the bus restart lost', async () => {
    const bus = fakeBus();
    const handle = createBusClient(bus.port, { commitIntervalMs: 1000 });
    handle.client.subscribe(nums, () => {});
    await bus.next('subscribe');
    bus.send({ v: 1, t: 'deliver', p: { topic: 'nums.v1', records: [rec(2)], seq: 1 } });
    await new Promise((r) => setTimeout(r, 10));
    bus.send({ v: 1, t: 'reset', p: { topic: 'nums.v1', reason: 'bus_restart' } });
    await new Promise((r) => setTimeout(r, 10));
    await handle.close();
    expect(commitsOf(bus.got)).toEqual([]);
  });
});

/** A handler that waits on the record at `offset` until `release` is called. */
function holdAt(offset: number) {
  let release: (() => void) | undefined;
  const held = new Promise<void>((r) => {
    release = r;
  });
  const fn = (r: { offset: number }): Promise<void> | undefined =>
    r.offset === offset ? held : undefined;
  return { fn, release: () => release?.() };
}

describe('delivery seq in commits (ADR 0016, points 10–12)', () => {
  it('a commit while a redelivered record waits covers only the deliveries before it', async () => {
    const bus = fakeBus();
    const { client } = createBusClient(bus.port, { commitIntervalMs: 30 });
    const h = holdAt(1);
    client.subscribe(nums, h.fn, { group: 'g' });
    await bus.next('subscribe');
    // 0 and 2 first; then 1 and 3, redelivered after another member left.
    bus.send({ v: 1, t: 'deliver', p: { topic: 'nums.v1', records: [rec(0), rec(2)], seq: 1 } });
    bus.send({ v: 1, t: 'deliver', p: { topic: 'nums.v1', records: [rec(1), rec(3)], seq: 2 } });
    await vi.waitUntil(() => commitsOf(bus.got).length === 1);
    // Offset 2 is reached, but delivery 2 isn't settled: the broker covers 0 and 2.
    expect(commitsOf(bus.got)).toEqual([[{ topic: 'nums.v1', offset: 2, seq: 1 }]]);
    h.release();
    await vi.waitUntil(() => commitsOf(bus.got).length === 2);
    expect(commitsOf(bus.got).at(-1)).toEqual([{ topic: 'nums.v1', offset: 3, seq: 2 }]);
  });

  it('close, while a delivery is partly handled, sends what is settled, the part included', async () => {
    const bus = fakeBus();
    const handle = createBusClient(bus.port, { commitIntervalMs: 1000 });
    const h = holdAt(4);
    handle.client.subscribe(nums, h.fn, { group: 'g' });
    await bus.next('subscribe');
    bus.send({ v: 1, t: 'deliver', p: { topic: 'nums.v1', records: [rec(0), rec(1)], seq: 1 } });
    bus.send({ v: 1, t: 'deliver', p: { topic: 'nums.v1', records: [3, 4, 5].map(rec), seq: 2 } });
    await new Promise((r) => setTimeout(r, 10));
    void handle.close();
    const sent = await bus.next('commits');
    expect(sent.p.offsets).toEqual([{ topic: 'nums.v1', offset: 3, seq: 1, partial: 1 }]);
  });

  it('a gap alone settles with the next delivery', async () => {
    const bus = fakeBus();
    const handle = createBusClient(bus.port, { commitIntervalMs: 1000 });
    handle.client.subscribe(nums, () => {});
    await bus.next('subscribe');
    bus.send({ v: 1, t: 'deliver', p: { topic: 'nums.v1', records: [rec(0)], seq: 1 } });
    bus.send({
      v: 1,
      t: 'deliver',
      p: { topic: 'nums.v1', records: [], gap: { from: 1, to: 4 }, seq: 2 },
    });
    bus.send({ v: 1, t: 'deliver', p: { topic: 'nums.v1', records: [rec(5)], seq: 3 } });
    await new Promise((r) => setTimeout(r, 10));
    void handle.close();
    const sent = await bus.next('commits');
    expect(sent.p.offsets).toEqual([{ topic: 'nums.v1', offset: 5, seq: 3 }]);
  });

  it('a commit by hand settles its record and every one delivered before it', async () => {
    const bus = fakeBus();
    const handle = createBusClient(bus.port, { commitIntervalMs: 1000 });
    const got: TypedRecord<number>[] = [];
    handle.client.subscribe(nums, (r) => void got.push(r), { group: 'g', autoCommit: false });
    await bus.next('subscribe');
    bus.send({ v: 1, t: 'deliver', p: { topic: 'nums.v1', records: [rec(5)], seq: 1 } });
    bus.send({ v: 1, t: 'deliver', p: { topic: 'nums.v1', records: [rec(3)], seq: 2 } });
    await vi.waitUntil(() => got.length === 2);
    const [, three] = got;
    if (three) handle.client.commit(three);
    void handle.close();
    const sent = await bus.next('commits');
    // 5 arrived first, so it's settled too: the offset reaches it.
    expect(sent.p.offsets).toEqual([{ topic: 'nums.v1', offset: 5, seq: 2 }]);
  });

  it('a record handled across a bus restart commits nothing on the new port', async () => {
    const bus = fakeBus();
    const handle = createBusClient(bus.port, { commitIntervalMs: 1000 });
    const h = holdAt(7);
    handle.client.subscribe(nums, h.fn, { group: 'g' });
    await bus.next('subscribe');
    bus.send({ v: 1, t: 'deliver', p: { topic: 'nums.v1', records: [rec(7)], seq: 4 } });
    await new Promise((r) => setTimeout(r, 10));
    const next = fakeBus();
    handle.reattach(next.port);
    await next.next('subscribe');
    // Its seq numbered the old connection's deliveries, not the new one's.
    h.release();
    await new Promise((r) => setTimeout(r, 10));
    await Promise.race([handle.close(), new Promise((r) => setTimeout(r, 10))]);
    expect(commitsOf(next.got)).toEqual([]);
  });
});
