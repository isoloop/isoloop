// A value that can't be copied to the bus worker (#738): only the call that
// carries it is rejected, with `not_encodable`.
import {
  BusError,
  type BusToIsolate,
  type HostToIsolate,
  type IsolateToBus,
  type TopicRef,
} from '@isoloop/protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createBusClient, type BusClientOptions } from './bus-client';

const told: TopicRef<unknown, unknown, unknown, unknown> = {
  name: 'told.v1',
  schema: { '~standard': {} },
};

const bad = (): unknown => ({ f() {} });
const rejected = { name: 'BusError', code: 'not_encodable' };

/** How a call settled: `ok`, the `BusError`'s code, or any other error as text. */
const outcome = (p: Promise<unknown>): Promise<string> =>
  p.then(
    () => 'ok',
    (e: unknown) => (e instanceof BusError ? e.code : String(e)),
  );

/** A bus that takes every call, or none with `answers: false`; `values` is what was published, in order. */
function fakeBus({ answers = true } = {}) {
  const { port1, port2 } = new MessageChannel();
  const got: IsolateToBus[] = [];
  const values: unknown[] = [];
  const post = (m: BusToIsolate): void => port1.postMessage(m);
  const p = { ok: true, value: null } as const;
  port1.addEventListener('message', (e: MessageEvent<IsolateToBus>) => {
    const m = e.data;
    got.push(m);
    if (m.t === 'publish') values.push(m.p.value);
    if (m.t === 'publishes') {
      values.push(...m.p.records.map((r) => r.value));
      if (answers)
        post({ v: 1, t: 'results', p: { results: m.p.records.map((r) => ({ re: r.id, p })) } });
    } else if (answers && m.id !== undefined) post({ v: 1, t: 'result', re: m.id, p });
  });
  port1.start();
  return { port: port2, got, values, post };
}

function setup(o: BusClientOptions = {}) {
  const bus = fakeBus();
  return { bus, handle: createBusClient(bus.port, o) };
}

describe('a value that can’t be copied to the bus', () => {
  it('rejects a publish made alone, and leaves nothing in flight', async () => {
    const { handle, bus } = setup();
    const { client } = handle;
    await expect(client.publish(told, bad())).rejects.toMatchObject(rejected);
    expect(handle.idle().inFlight).toBe(0);
    expect(bus.got).toEqual([]);
  });

  it('rejects only the bad ones of the publishes made in one task; the others go in order', async () => {
    const { handle, bus } = setup();
    const { client } = handle;
    const all = [1, bad(), 2, bad(), 3].map((v) => client.publish(told, v));
    const settled = await Promise.all(all.map(outcome));
    expect(settled).toEqual(['ok', 'not_encodable', 'ok', 'not_encodable', 'ok']);
    expect(bus.values).toEqual([1, 2, 3]);
    expect(handle.idle().inFlight).toBe(0);
  });

  it('rejects a value nested too deeply to copy', async () => {
    // Chromium throws a RangeError here, not a DataCloneError (#762). An
    // engine that copies it publishes it, so a function sits at the bottom.
    const { handle } = setup();
    const { client } = handle;
    let deep: unknown = bad();
    for (let i = 0; i < 100_000; i++) deep = [deep];
    await expect(client.publish(told, deep)).rejects.toMatchObject(rejected);
    expect(handle.idle().inFlight).toBe(0);
  });

  it('rejects a value whose getter throws, whatever it throws', async () => {
    const { handle, bus } = setup();
    const { client } = handle;
    const value = {
      get n(): number {
        throw new TypeError('no n');
      },
    };
    const all = [1, value, 2].map((v) => client.publish(told, v));
    await expect(all[1]).rejects.toMatchObject({
      ...rejected,
      message: "the value can't be copied to the bus worker: TypeError: no n",
    });
    await Promise.all([all[0], all[2]]);
    expect(bus.values).toEqual([1, 2]);
    expect(handle.idle().inFlight).toBe(0);
  });

  it('rejects a value whose getter throws something with no text', async () => {
    const { handle, bus } = setup();
    const { client } = handle;
    const value = {
      get n(): number {
        // `String()` throws on it.
        throw Object.create(null);
      },
    };
    const all = [1, value, 2].map((v) => client.publish(told, v));
    await expect(all[1]).rejects.toMatchObject({
      ...rejected,
      message: "the value can't be copied to the bus worker",
    });
    await Promise.all([all[0], all[2]]);
    expect(bus.values).toEqual([1, 2]);
    expect(handle.idle().inFlight).toBe(0);
  });

  it('frees the slots of the calls it rejects', async () => {
    const { client } = setup({ inboxLimit: 3 }).handle;
    const all = [bad(), bad(), bad()].map((v) => client.publish(told, v));
    const refused = await Promise.all(all.map(outcome));
    expect(refused).toEqual(['not_encodable', 'not_encodable', 'not_encodable']);
    await expect(client.publish(told, 1)).resolves.toBeUndefined();
  });

  it('doesn’t reject a request made after a held bad publish', async () => {
    const { handle, bus } = setup();
    const { client } = handle;
    const first = client.publish(told, 1);
    const held = client.publish(told, bad());
    const asked = client.request(told, 'q');
    await expect(held).rejects.toMatchObject(rejected);
    await expect(first).resolves.toBeUndefined();
    await expect(asked).resolves.toBeNull();
    expect(bus.got.map((m) => m.t)).toEqual(['publish', 'request']);
    expect(handle.idle().inFlight).toBe(0);
  });

  it('rejects a request', async () => {
    const { handle } = setup();
    const { client } = handle;
    await expect(client.request(told, bad())).rejects.toMatchObject(rejected);
    expect(handle.idle().inFlight).toBe(0);
  });

  it('rejects a reply, and the handler can still answer the request', async () => {
    const { handle, bus } = setup();
    const { client } = handle;
    const outcomes: string[] = [];
    client.subscribe(told, async (r) => {
      for (const v of [bad(), 'fine'])
        // oxlint-disable-next-line no-await-in-loop -- the second answer follows the first's refusal
        outcomes.push(await outcome(client.reply(r, v)));
    });
    bus.post({
      v: 1,
      t: 'deliver',
      p: { topic: told.name, seq: 1, records: [{ offset: 0, ts: 0, producer: 'a', value: 'q' }] },
    });
    await vi.waitUntil(() => outcomes.length === 2);
    expect(outcomes).toEqual(['not_encodable', 'ok']);
    expect(handle.idle().inFlight).toBe(0);
  });

  it('after a bus restart, re-sends the rest when a value can no longer be copied', async () => {
    const old = fakeBus({ answers: false });
    const handle = createBusClient(old.port);
    const { client } = handle;
    // Sent as it is now; the caller changes it before the bus has answered.
    const changed: Record<string, unknown> = { n: 1 };
    const first = client.publish(told, changed);
    const second = client.publish(told, 2);
    await vi.waitUntil(() => old.values.length === 2);
    changed['f'] = () => {};
    const fresh = fakeBus();
    handle.reattach(fresh.port);
    await expect(first).rejects.toMatchObject(rejected);
    await expect(second).resolves.toBeUndefined();
    expect(fresh.values).toEqual([2]);
    expect(handle.idle().inFlight).toBe(0);
  });
});

describe('in a real isolate', () => {
  const workers: Worker[] = [];
  afterEach(() => {
    for (const w of workers.splice(0)) w.terminate();
  });

  it('a bad publish between two valid ones doesn’t crash it', async () => {
    const worker = new Worker(new URL('../bootstrap.ts', import.meta.url), { type: 'module' });
    workers.push(worker);
    const errors: string[] = [];
    worker.addEventListener('error', (e) => {
      e.preventDefault();
      errors.push(e.message);
    });
    const bus = fakeBus();
    const init: HostToIsolate = {
      v: 1,
      t: 'init',
      p: {
        isolateId: 'T',
        protocol: { min: 1, max: 1 },
        renderFmt: 'none',
        config: null,
        grants: { publish: ['*'], subscribe: ['*'] },
        busPort: bus.port,
        heartbeatMs: 100,
        src: new URL('../__fixtures__/bad-publish.ts', import.meta.url).href,
      },
    };
    worker.postMessage(init, [bus.port]);
    await vi.waitUntil(() => bus.values.length === 3 || errors.length > 0, { timeout: 5000 });
    expect(errors).toEqual([]);
    expect(bus.values).toEqual([1, 2, ['ok', 'BusError not_encodable', 'ok']]);
  });
});
