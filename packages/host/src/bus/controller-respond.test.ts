// What a `kernel.respond` connection says to the bus, against a stand-in bus
// worker that logs every message it gets on a BroadcastChannel and delivers
// the records a test sends it.
import type { BusRecord } from '@isoloop/protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';
import list from '../__fixtures__/respond-contracts';
import { DEFAULT_SUPERVISOR_CONFIG } from '../supervisor/machine';
import { createBusController, type BusController } from './controller';

const LOG = 'isoloop-test-respond';
const CMD = 'isoloop-test-respond:cmd';
const TOPIC = 'respond.page.v1';

const scriptedBus = URL.createObjectURL(
  new Blob(
    [
      `const log = new BroadcastChannel(${JSON.stringify(LOG)});
      const cmd = new BroadcastChannel(${JSON.stringify(CMD)});
      const ports = new Map();
      self.addEventListener('message', (e) => {
        const m = e.data;
        if (!m) return;
        if (m.t === 'attach') {
          const { isolateId, reattach, port } = m.p;
          log.postMessage({ t: 'attach', id: isolateId, reattach: reattach === true });
          ports.set(isolateId, port);
          port.onmessage = (ev) => {
            const d = ev.data;
            log.postMessage({ on: isolateId, t: d.t, p: d.p });
            if (d.id !== undefined) port.postMessage({ v: 1, t: 'result', re: d.id, p: { ok: true, value: null } });
          };
          return;
        }
        log.postMessage({ t: m.t, p: m.t === 'detach' ? m.p : m.t === 'request' ? { topic: m.p.topic } : undefined });
        if (m.t === 'boot') self.postMessage({ v: 1, t: 'ready', p: {} });
      });
      cmd.onmessage = (e) => ports.get(e.data.to)?.postMessage(e.data.msg);`,
    ],
    { type: 'text/javascript' },
  ),
);

type Logged = {
  t: string;
  id?: string;
  on?: string;
  reattach?: boolean;
  p?: Record<string, unknown>;
};

const noop = (): void => {};
const controllers: BusController[] = [];
const channels: BroadcastChannel[] = [];
afterEach(() => {
  for (const c of controllers.splice(0)) c.destroy();
  for (const ch of channels.splice(0)) ch.close();
});

async function setup() {
  let ready = 0;
  const log: Logged[] = [];
  const ch = new BroadcastChannel(LOG);
  ch.addEventListener('message', (e: MessageEvent<Logged>) => log.push(e.data));
  const cmd = new BroadcastChannel(CMD);
  channels.push(ch, cmd);
  const c = createBusController({
    workerUrl: scriptedBus,
    contracts: { url: 'about:blank', list },
    heartbeatMs: 100,
    supervisor: {
      ...DEFAULT_SUPERVISOR_CONFIG,
      backoff: { ...DEFAULT_SUPERVISOR_CONFIG.backoff, initialMs: 20 },
    },
    hostLagMs: () => 0,
    dev: false,
    commitIntervalMs: 0,
    events: {
      ready: () => {
        ready++;
      },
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
  controllers.push(c);
  await vi.waitUntil(() => ready === 1);
  /** Delivers `records` to connection `to` as one `deliver`. */
  const deliver = (to: string, seq: number, records: BusRecord[]): void => {
    cmd.postMessage({ to, msg: { v: 1, t: 'deliver', p: { topic: TOPIC, records, seq } } });
  };
  const connId = async (): Promise<string> => {
    await vi.waitUntil(() => log.some((l) => l.t === 'subscribe' && l.p?.topic === TOPIC));
    const id = log.find((l) => l.t === 'subscribe' && l.p?.topic === TOPIC)?.on;
    if (id === undefined) throw new Error('no respond connection');
    return id;
  };
  return { c, log, deliver, connId, ready: () => ready };
}

const req = (offset: number, n = offset): BusRecord => ({
  offset,
  value: { n },
  ts: Date.now(),
  producer: 'host',
  req: { from: 'host', id: `r${offset}` },
});

const tick = (ms = 50): Promise<void> => new Promise((r) => setTimeout(r, ms));

function gate() {
  let open!: () => void;
  const promise = new Promise<void>((r) => {
    open = r;
  });
  return { promise, open };
}

describe('BusController.respond', () => {
  it('subscribes from latest on a connection of its own that may publish nothing', async () => {
    const { c, log, connId } = await setup();
    c.respond(TOPIC, () => ({ n: 0, by: 'host' }));
    const id = await connId();
    expect(id).toMatch(/^isoloop:host:\d+$/);
    expect(log.find((l) => l.on === id && l.t === 'subscribe')?.p).toEqual({
      topic: TOPIC,
      from: 'latest',
    });
  });

  it('replies on its own port, and commits every request before the oldest one still running', async () => {
    const { c, log, deliver, connId } = await setup();
    const first = gate();
    c.respond(TOPIC, async (r) => {
      const n = r.offset;
      if (n === 0) await first.promise;
      return { n, by: 'host' };
    });
    const id = await connId();
    deliver(id, 1, [req(0), req(1), req(2)]);
    await vi.waitUntil(() => log.filter((l) => l.on === id && l.t === 'reply').length === 2);
    await tick();
    expect(log.filter((l) => l.on === id && l.t === 'commits')).toEqual([]);
    first.open();
    await vi.waitUntil(() => log.some((l) => l.on === id && l.t === 'commits'));
    expect(log.filter((l) => l.on === id && l.t === 'reply').map((l) => l.p?.offset)).toEqual([
      1, 2, 0,
    ]);
    expect(log.find((l) => l.on === id && l.t === 'commits')?.p).toEqual({
      offsets: [{ topic: TOPIC, offset: 2, seq: 1 }],
    });
  });

  it('settles a record without a request at once, and commits past it', async () => {
    const { c, log, deliver, connId } = await setup();
    const calls: number[] = [];
    c.respond(TOPIC, (r) => {
      calls.push(r.offset);
      return { n: 0, by: 'host' };
    });
    const id = await connId();
    deliver(id, 1, [{ offset: 0, value: { n: 0 }, ts: 0, producer: 'host' }]);
    await vi.waitUntil(() => log.some((l) => l.on === id && l.t === 'commits'));
    expect(calls).toEqual([]);
    expect(log.find((l) => l.on === id && l.t === 'commits')?.p).toEqual({
      offsets: [{ topic: TOPIC, offset: 0, seq: 1 }],
    });
  });

  it('a handler that throws or rejects is logged, sends no reply, and still lets the commit pass', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { c, log, deliver, connId } = await setup();
    c.respond(TOPIC, (r) => {
      if (r.offset === 0) throw new Error('thrown');
      return Promise.reject(new Error('rejected'));
    });
    const id = await connId();
    deliver(id, 1, [req(0), req(1)]);
    await vi.waitUntil(() => error.mock.calls.length === 2);
    await vi.waitUntil(() => log.some((l) => l.on === id && l.t === 'commits'));
    expect(log.filter((l) => l.on === id && l.t === 'reply')).toEqual([]);
    expect(String(error.mock.calls[0]?.[0])).toMatch(/kernel\.respond handler threw/);
    error.mockRestore();
  });

  it('off(): unsubscribes at once, running handlers still reply, no commits, detach drops offsets after the last one', async () => {
    const { c, log, deliver, connId } = await setup();
    const slow = gate();
    let signal: AbortSignal | undefined;
    const off = c.respond(TOPIC, async (r, s) => {
      signal = s;
      await slow.promise;
      return { n: r.offset, by: 'host' };
    });
    const id = await connId();
    deliver(id, 1, [req(0)]);
    await vi.waitUntil(() => signal !== undefined);
    off();
    off();
    await vi.waitUntil(() => log.some((l) => l.on === id && l.t === 'unsubscribe'));
    await tick();
    expect(log.some((l) => l.t === 'detach')).toBe(false);
    expect(signal?.aborted).toBe(false);
    slow.open();
    await vi.waitUntil(() => log.some((l) => l.t === 'detach'));
    const mine = log.filter((l) => l.on === id || l.t === 'detach');
    expect(mine.map((l) => l.t)).toEqual(['subscribe', 'unsubscribe', 'reply', 'detach']);
    expect(log.find((l) => l.t === 'detach')?.p).toEqual({ isolateId: id, keepOffsets: false });
  });

  it('off() with nothing running detaches at once', async () => {
    const { c, log, connId } = await setup();
    const off = c.respond(TOPIC, () => ({ n: 0, by: 'host' }));
    const id = await connId();
    off();
    await vi.waitUntil(() => log.some((l) => l.t === 'detach'));
    expect(log.find((l) => l.t === 'detach')?.p).toEqual({ isolateId: id, keepOffsets: false });
  });

  it('after a bus crash: bound first, before queued calls and older connections; old replies dropped, old signals aborted', async () => {
    const { c, log, deliver, connId, ready } = await setup();
    c.subscribe({ topic: 'respond.out.v1', from: 'latest', fn: noop });
    let runs = 0;
    const signals: AbortSignal[] = [];
    c.respond(TOPIC, async (r, signal) => {
      runs++;
      signals.push(signal);
      await new Promise((resolve) => signal.addEventListener('abort', resolve));
      return { n: r.offset, by: 'old' };
    });
    const id = await connId();
    // A host request the old bus never answers: re-sent to the new one.
    void c.request(TOPIC, undefined, { n: 9 }, { timeoutMs: 5000 }).result;
    deliver(id, 1, [req(0)]);
    await vi.waitUntil(() => runs === 1);
    const before = log.length;
    c.crash();
    await vi.waitUntil(() => ready() === 2);
    await vi.waitUntil(() => log.slice(before).filter((l) => l.t === 'subscribe').length === 2);
    expect(signals[0]?.aborted).toBe(true);
    const after = log.slice(before);
    const order = after
      .filter((l) => l.t === 'boot' || l.t === 'attach' || l.t === 'request')
      .map((l) => (l.t === 'attach' ? `attach ${l.id === id ? 'respond' : 'other'}` : l.t));
    expect(order).toEqual(['boot', 'attach respond', 'request', 'attach other']);
    expect(after.find((l) => l.t === 'attach' && l.id === id)?.reattach).toBe(true);
    await tick(100);
    // The old run settled once aborted; its reply went nowhere.
    expect(after.filter((l) => l.t === 'reply')).toEqual([]);
  });

  it('a stopped responder still running a handler is not bound again after a crash', async () => {
    const { c, log, deliver, connId, ready } = await setup();
    let signal: AbortSignal | undefined;
    const off = c.respond(TOPIC, (_r, s) => {
      signal = s;
      return new Promise(() => {});
    });
    const id = await connId();
    deliver(id, 1, [req(0)]);
    await vi.waitUntil(() => signal !== undefined);
    off();
    await vi.waitUntil(() => log.some((l) => l.on === id && l.t === 'unsubscribe'));
    const before = log.length;
    c.crash();
    await vi.waitUntil(() => ready() === 2);
    await tick(100);
    expect(signal?.aborted).toBe(true);
    expect(log.slice(before).filter((l) => l.t === 'attach' || l.on === id)).toEqual([]);
  });

  it('destroy() aborts every running handler', async () => {
    const { c, deliver, connId } = await setup();
    let signal: AbortSignal | undefined;
    c.respond(TOPIC, (_r, s) => {
      signal = s;
      return new Promise(() => {});
    });
    deliver(await connId(), 1, [req(0)]);
    await vi.waitUntil(() => signal !== undefined);
    c.destroy();
    expect(signal?.aborted).toBe(true);
  });
});
