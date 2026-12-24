// What a `kernel.respond` connection says to the bus, against a stand-in bus
// worker that logs every message it gets on a BroadcastChannel and delivers
// the records a test sends it.
import type { BusRecord } from '@isoloop/protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';
import list, { saved } from '../__fixtures__/respond-contracts';
import { BusError, createKernel } from '../index';
import { DEFAULT_SUPERVISOR_CONFIG } from '../supervisor/machine';
import { createBusController, type BusController } from './controller';

const LOG = 'isoloop-test-respond';
const CMD = 'isoloop-test-respond:cmd';
const TOPIC = 'respond.page.v1';
/** The stand-in bus confirms a subscribe to these topics only when a test releases them. */
const HELD = 'respond.saved.v1';
const HELD_TOO = 'respond.tool.v1';
/** The stand-in bus refuses a subscribe to this topic, when a test releases it. */
const REFUSED = 'respond.refused.v1';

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
            const answer = () => port.postMessage({ v: 1, t: 'result', re: d.id, p: { ok: true, value: null } });
            if (d.id === undefined) return;
            if (d.t === 'subscribe' && ${JSON.stringify([HELD, HELD_TOO])}.includes(d.p.topic)) held.push(answer);
            else if (d.t === 'subscribe' && d.p.topic === ${JSON.stringify(REFUSED)}) held.push(() => port.postMessage({ v: 1, t: 'result', re: d.id, p: { ok: false, error: { code: 'forbidden', message: 'refused: subscribe' } } }));
            else if (d.t === 'reply' && refuse) port.postMessage({ v: 1, t: 'result', re: d.id, p: { ok: false, error: { code: refuse, message: 'refused: ' + refuse } } });
            else if (d.t === 'reply' && holdReplies) held.push(answer);
            else answer();
          };
          return;
        }
        log.postMessage({ t: m.t, p: m.t === 'detach' ? m.p : m.t === 'request' ? { topic: m.p.topic, value: m.p.value } : undefined });
        if (m.t === 'boot') self.postMessage({ v: 1, t: 'ready', p: {} });
      });
      const held = [];
      let holdReplies = false;
      let refuse;
      cmd.onmessage = (e) => {
        if (e.data.holdReplies) holdReplies = true;
        else if (e.data.refuse) refuse = e.data.refuse;
        else if (e.data.release) for (const answer of held.splice(0)) answer();
        else ports.get(e.data.to)?.postMessage(e.data.msg);
      };`,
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
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  for (const c of controllers.splice(0)) c.destroy();
  for (const ch of channels.splice(0)) ch.close();
});

async function setup(o: { commitIntervalMs?: number; before?: (c: BusController) => void } = {}) {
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
    commitIntervalMs: o.commitIntervalMs ?? 0,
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
  o.before?.(c);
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
  /** Confirms every subscribe to `HELD`, and every reply, the bus is holding. */
  const release = (): void => {
    cmd.postMessage({ release: true });
  };
  /** From now on the stand-in bus answers a `reply` only on `release()`. */
  const holdReplies = (): void => {
    cmd.postMessage({ holdReplies: true });
  };
  /** From now on the stand-in bus refuses every `reply` with `code`. */
  const refuseReplies = (code: string): void => {
    cmd.postMessage({ refuse: code });
  };
  return { c, log, deliver, connId, release, holdReplies, refuseReplies, ready: () => ready };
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

/** The handler failures `kernel.respond` logged. */
const handlerLogs = (error: { mock: { calls: unknown[][] } }): string[] =>
  error.mock.calls.map((call) => String(call[0])).filter((m) => m.includes('handler threw'));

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

  it("after off(), a record delivered on the open port doesn't run the handler", async () => {
    const { c, log, deliver, connId } = await setup();
    const slow = gate();
    const seen: number[] = [];
    const off = c.respond(TOPIC, async (r) => {
      seen.push(r.offset);
      await slow.promise;
      return { n: r.offset, by: 'host' };
    });
    const id = await connId();
    deliver(id, 1, [req(0)]);
    await vi.waitUntil(() => seen.length === 1);
    off();
    await vi.waitUntil(() => log.some((l) => l.on === id && l.t === 'unsubscribe'));
    deliver(id, 2, [req(1)]);
    await tick();
    expect(seen).toEqual([0]);
    slow.open();
    await vi.waitUntil(() => log.some((l) => l.t === 'detach'));
    expect(log.filter((l) => l.on === id && l.t === 'reply').map((l) => l.p?.offset)).toEqual([0]);
  });

  it("after off(), detaches only once the bus has answered the last handler's reply", async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { c, log, deliver, connId, release, holdReplies } = await setup();
    holdReplies();
    const slow = gate();
    let started = false;
    const off = c.respond(TOPIC, async (r) => {
      started = true;
      await slow.promise;
      return { n: r.offset, by: 'host' };
    });
    const id = await connId();
    deliver(id, 1, [req(0)]);
    await vi.waitUntil(() => started);
    off();
    slow.open();
    await vi.waitUntil(() => log.some((l) => l.on === id && l.t === 'reply'));
    await tick();
    expect(log.some((l) => l.t === 'detach')).toBe(false);
    release();
    await vi.waitUntil(() => log.some((l) => l.t === 'detach'));
    expect(log.find((l) => l.t === 'detach')?.p).toEqual({ isolateId: id, keepOffsets: false });
    expect(error).not.toHaveBeenCalled();
    error.mockRestore();
  });

  it("off() right after the last reply went out waits for the bus's answer to it", async () => {
    const { c, log, deliver, connId, release, holdReplies } = await setup();
    holdReplies();
    const off = c.respond(TOPIC, (r) => ({ n: r.offset, by: 'host' }));
    const id = await connId();
    deliver(id, 1, [req(0)]);
    await vi.waitUntil(() => log.some((l) => l.on === id && l.t === 'reply'));
    off();
    await tick();
    expect(log.some((l) => l.t === 'detach')).toBe(false);
    release();
    await vi.waitUntil(() => log.some((l) => l.t === 'detach'));
  });

  it('a stopped responder waiting for the answer to its reply ends when the bus crashes', async () => {
    const { c, log, deliver, connId, holdReplies, ready } = await setup();
    holdReplies();
    const off = c.respond(TOPIC, (r) => ({ n: r.offset, by: 'host' }));
    const id = await connId();
    deliver(id, 1, [req(0)]);
    await vi.waitUntil(() => log.some((l) => l.on === id && l.t === 'reply'));
    off();
    await tick();
    expect(log.some((l) => l.t === 'detach')).toBe(false);
    c.crash();
    await vi.waitUntil(() => ready() === 2);
    await tick();
    expect(log.filter((l) => l.t === 'attach' && l.id === id).length).toBe(1);
  });

  it("a reply that can't be cloned is logged, sends nothing, still lets the commit pass, and off() detaches", async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const unhandled: unknown[] = [];
    const onUnhandled = (e: PromiseRejectionEvent): void => {
      unhandled.push(e.reason);
      e.preventDefault();
    };
    window.addEventListener('unhandledrejection', onUnhandled);
    try {
      const { c, log, deliver, connId } = await setup();
      const off = c.respond(TOPIC, (r) =>
        r.offset % 2 === 0 ? () => {} : { n: r.offset, by: 'host' },
      );
      const id = await connId();
      deliver(id, 1, [req(0), req(1)]);
      await vi.waitUntil(() => log.some((l) => l.on === id && l.t === 'commits'));
      expect(log.find((l) => l.on === id && l.t === 'commits')?.p).toEqual({
        offsets: [{ topic: TOPIC, offset: 1, seq: 1 }],
      });
      expect(log.filter((l) => l.on === id && l.t === 'reply').map((l) => l.p?.offset)).toEqual([
        1,
      ]);
      deliver(id, 2, [req(2)]);
      await vi.waitUntil(() => error.mock.calls.length === 2);
      off();
      await vi.waitUntil(() => log.some((l) => l.t === 'detach'));
      expect(log.find((l) => l.t === 'detach')?.p).toEqual({ isolateId: id, keepOffsets: false });
      expect(String(error.mock.calls[0]?.[0])).toMatch(
        /kernel\.respond could not send the reply on respond\.page\.v1/,
      );
      expect(unhandled).toEqual([]);
    } finally {
      window.removeEventListener('unhandledrejection', onUnhandled);
    }
  });

  it('a refused reply is logged, except already_replied and timeout', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { c, log, deliver, connId, refuseReplies } = await setup();
    c.respond(TOPIC, (r) => ({ n: r.offset, by: 'host' }));
    const id = await connId();
    const codes = ['too_large', 'forbidden', 'already_replied', 'timeout'];
    for (const [offset, code] of codes.entries()) {
      refuseReplies(code);
      // oxlint-disable-next-line no-await-in-loop -- one refusal code at a time
      await tick(20);
      deliver(id, offset + 1, [req(offset)]);
      // oxlint-disable-next-line no-await-in-loop -- one refusal code at a time
      await vi.waitUntil(() => log.filter((l) => l.on === id && l.t === 'reply').length > offset);
      // oxlint-disable-next-line no-await-in-loop -- one refusal code at a time
      await tick();
    }
    expect(error.mock.calls.map((call) => String(call[0]))).toEqual([
      '[isoloop] kernel.respond: the bus refused a reply on respond.page.v1: refused: too_large',
      '[isoloop] kernel.respond: the bus refused a reply on respond.page.v1: refused: forbidden',
    ]);
  });

  it('off() from a handler starts none of the records after it in the same delivery', async () => {
    const { c, log, deliver, connId } = await setup();
    const seen: number[] = [];
    const off = c.respond(TOPIC, (r) => {
      seen.push(r.offset);
      if (r.offset === 0) off();
      return { n: r.offset, by: 'host' };
    });
    const id = await connId();
    deliver(id, 1, [req(0), req(1), req(2)]);
    await vi.waitUntil(() => log.some((l) => l.t === 'detach'));
    expect(seen).toEqual([0]);
    expect(log.filter((l) => l.on === id && l.t === 'reply').map((l) => l.p?.offset)).toEqual([0]);
  });

  it('off() and a throw from a handler: logged, and none of the records after it start', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { c, log, deliver, connId } = await setup();
    const seen: number[] = [];
    const off = c.respond(TOPIC, (r) => {
      seen.push(r.offset);
      if (r.offset === 0) {
        off();
        throw new Error('fatal');
      }
      return { n: r.offset, by: 'host' };
    });
    const id = await connId();
    deliver(id, 1, [req(0), req(1), req(2)]);
    await vi.waitUntil(() => log.some((l) => l.t === 'detach'));
    await tick();
    expect(seen).toEqual([0]);
    expect(log.filter((l) => l.on === id && l.t === 'reply')).toEqual([]);
    expect(error.mock.calls.map((call) => String(call[0]))).toEqual([
      '[isoloop] kernel.respond handler threw on respond.page.v1',
    ]);
  });

  it('destroy() from a handler starts none of the records after it in the same delivery', async () => {
    const { c, deliver, connId } = await setup();
    const seen: number[] = [];
    const signals: AbortSignal[] = [];
    c.respond(TOPIC, (r, signal) => {
      seen.push(r.offset);
      signals.push(signal);
      if (r.offset === 0) c.destroy();
      return new Promise(() => {});
    });
    const id = await connId();
    deliver(id, 1, [req(0), req(1), req(2)]);
    await vi.waitUntil(() => seen.length > 0);
    await tick();
    expect(seen).toEqual([0]);
    expect(signals[0]?.aborted).toBe(true);
  });

  it('a bus crash from a handler starts none of the records after it in the same delivery', async () => {
    const { c, deliver, connId, ready } = await setup();
    const seen: number[] = [];
    let crashed = false;
    c.respond(TOPIC, (r) => {
      seen.push(r.offset);
      if (!crashed) {
        crashed = true;
        c.crash();
      }
      return { n: r.offset, by: 'host' };
    });
    const id = await connId();
    deliver(id, 1, [req(0), req(1), req(2)]);
    await vi.waitUntil(() => ready() === 2);
    await tick();
    expect(seen).toEqual([0]);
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
    // A publish and a request the old bus never answers: re-sent to the new one.
    void c.publish('respond.out.v1', undefined, { n: 8 });
    void c.request(TOPIC, undefined, { n: 9 }, { timeoutMs: 5000 }).result;
    deliver(id, 1, [req(0)]);
    await vi.waitUntil(() => runs === 1);
    const before = log.length;
    c.crash();
    await vi.waitUntil(() => ready() === 2);
    await vi.waitUntil(() => log.slice(before).filter((l) => l.t === 'subscribe').length === 2);
    await vi.waitUntil(() => log.slice(before).some((l) => l.t === 'request'));
    expect(signals[0]?.aborted).toBe(true);
    const after = log.slice(before);
    const order = after
      .filter((l) => ['boot', 'attach', 'publish', 'request'].includes(l.t))
      .map((l) => (l.t === 'attach' ? `attach ${l.id === id ? 'respond' : 'other'}` : l.t));
    // The request waits for the respond connection's subscribe, so it comes last.
    expect(order).toEqual(['boot', 'attach respond', 'publish', 'attach other', 'request']);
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

  it("a handler that rejects after a bus crash aborted its signal isn't logged, whatever the error", async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { c, deliver, connId, ready } = await setup();
    let runs = 0;
    let failed = 0;
    c.respond(TOPIC, async (r, signal) => {
      runs++;
      await new Promise((resolve) => signal.addEventListener('abort', resolve));
      failed++;
      // One fails with the signal's own reason, one with an error of its own.
      throw r.offset === 0 ? signal.reason : new Error('engine stopped');
    });
    deliver(await connId(), 1, [req(0), req(1)]);
    await vi.waitUntil(() => runs === 2);
    c.crash();
    await vi.waitUntil(() => failed === 2 && ready() === 2);
    await tick();
    expect(handlerLogs(error)).toEqual([]);
  });

  it("a handler that rejects after destroy() aborted its signal isn't logged", async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { c, deliver, connId } = await setup();
    let runs = 0;
    let failed = 0;
    c.respond(TOPIC, async (_r, signal) => {
      runs++;
      await new Promise((resolve) => signal.addEventListener('abort', resolve));
      failed++;
      throw signal.reason;
    });
    deliver(await connId(), 1, [req(0)]);
    await vi.waitUntil(() => runs === 1);
    c.destroy();
    await vi.waitUntil(() => failed === 1);
    await tick();
    expect(handlerLogs(error)).toEqual([]);
  });

  it("a handler that throws at once after its signal aborted isn't logged", async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { c, deliver, connId } = await setup();
    let aborted: boolean | undefined;
    c.respond(TOPIC, (_r, signal) => {
      c.destroy();
      aborted = signal.aborted;
      throw new Error('after destroy');
    });
    deliver(await connId(), 1, [req(0)]);
    await vi.waitUntil(() => aborted !== undefined);
    await tick();
    expect(aborted).toBe(true);
    expect(handlerLogs(error)).toEqual([]);
  });

  it("an AbortError from the handler's own controller is logged while its signal is live", async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { c, deliver, connId } = await setup();
    const signals: AbortSignal[] = [];
    c.respond(TOPIC, async (_r, signal) => {
      signals.push(signal);
      const own = new AbortController();
      own.abort();
      own.signal.throwIfAborted();
    });
    deliver(await connId(), 1, [req(0)]);
    await vi.waitUntil(() => handlerLogs(error).length === 1);
    expect(signals.map((s) => s.aborted)).toEqual([false]);
    expect(error.mock.calls[0]?.[1]).toMatchObject({ name: 'AbortError' });
  });

  it("a host request on the topic is sent only after the subscribe is confirmed; a request on another topic isn't held; an aborted held request is never sent; after a bus crash, unanswered requests wait for the new bus's subscribe", async () => {
    const { c, log, release, ready } = await setup();
    c.respond(HELD, () => ({ n: 0, by: 'host' }));
    await vi.waitUntil(() => log.some((l) => l.t === 'subscribe' && l.p?.topic === HELD));
    const requests = (topic: string, from = 0): number =>
      log.slice(from).filter((l) => l.t === 'request' && l.p?.topic === topic).length;
    void c.request(HELD, undefined, { n: 1 }, { timeoutMs: 5000 }).result;
    const aborted = c.request(HELD, undefined, { n: 2 }, { timeoutMs: 5000 });
    void c.request(TOPIC, undefined, { n: 3 }, { timeoutMs: 5000 }).result;
    aborted.cancel();
    await vi.waitUntil(() => requests(TOPIC) === 1);
    await tick();
    expect(requests(HELD)).toBe(0);
    release();
    await vi.waitUntil(() => requests(HELD) === 1);
    await tick();
    expect(requests(HELD)).toBe(1);

    // Held or sent, a request the dead bus never answered waits for the new bus's subscribe.
    c.respond(HELD_TOO, () => ({ n: 0, by: 'host' }));
    await vi.waitUntil(() => log.some((l) => l.t === 'subscribe' && l.p?.topic === HELD_TOO));
    const pending = c.request(HELD_TOO, undefined, { n: 4 }, { timeoutMs: 5000 });
    await tick();
    expect(requests(HELD_TOO)).toBe(0);
    const before = log.length;
    c.crash();
    await vi.waitUntil(() => ready() === 2);
    await vi.waitUntil(() => log.slice(before).filter((l) => l.t === 'subscribe').length === 2);
    await tick();
    expect(requests(HELD_TOO, before) + requests(HELD, before)).toBe(0);
    release();
    await vi.waitUntil(() => requests(HELD_TOO, before) === 1);
    // The first request, never answered by the stand-in bus, is re-sent; the aborted one never is.
    await vi.waitUntil(() => requests(HELD, before) === 1);
    await tick();
    expect(requests(HELD)).toBe(2);
    pending.cancel();
  });

  it('off() before the subscribe is confirmed sends the held requests in order, once', async () => {
    const { c, log, release } = await setup();
    const sent = (): unknown[] =>
      log.filter((l) => l.t === 'request' && l.p?.topic === HELD).map((l) => l.p?.value);
    const off = c.respond(HELD, () => ({ n: 0, by: 'host' }));
    await vi.waitUntil(() => log.some((l) => l.t === 'subscribe' && l.p?.topic === HELD));
    void c.request(HELD, undefined, { n: 1 }, { timeoutMs: 5000 }).result;
    void c.request(HELD, undefined, { n: 2 }, { timeoutMs: 5000 }).result;
    await tick();
    expect(sent()).toEqual([]);
    off();
    await vi.waitUntil(() => sent().length === 2);
    expect(sent()).toEqual([{ n: 1 }, { n: 2 }]);
    // The bus's late answer to the subscribe sends nothing again.
    release();
    await tick();
    expect(sent()).toHaveLength(2);
  });

  it('a failed subscribe is logged and sends the held requests in order', async () => {
    const { c, log, release } = await setup();
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const sent = (): unknown[] =>
      log.filter((l) => l.t === 'request' && l.p?.topic === REFUSED).map((l) => l.p?.value);
    c.respond(REFUSED, () => ({ n: 0, by: 'host' }));
    await vi.waitUntil(() => log.some((l) => l.t === 'subscribe' && l.p?.topic === REFUSED));
    void c.request(REFUSED, undefined, { n: 1 }, { timeoutMs: 5000 }).result;
    void c.request(REFUSED, undefined, { n: 2 }, { timeoutMs: 5000 }).result;
    await tick();
    expect(sent()).toEqual([]);
    expect(error).not.toHaveBeenCalled();
    release();
    await vi.waitUntil(() => sent().length === 2);
    expect(sent()).toEqual([{ n: 1 }, { n: 2 }]);
    expect(error).toHaveBeenCalledTimes(1);
    expect(error).toHaveBeenCalledWith(
      `[isoloop] kernel.respond could not subscribe to ${REFUSED}: refused: subscribe`,
    );
    // Nothing waits any more: the next request goes out at once.
    void c.request(REFUSED, undefined, { n: 3 }, { timeoutMs: 5000 }).result;
    await vi.waitUntil(() => sent().length === 3);
  });

  it('after a bus crash, sends none of the commits the old bus never got', async () => {
    const { c, log, deliver, connId, ready } = await setup({ commitIntervalMs: 1000 });
    c.respond(TOPIC, (r) => ({ n: r.offset, by: 'host' }));
    const id = await connId();
    deliver(id, 1, [req(0)]);
    await vi.waitUntil(() => log.some((l) => l.on === id && l.t === 'reply'));
    // Settled, and its commit waits for the interval.
    const before = log.length;
    c.crash();
    await vi.waitUntil(() => ready() === 2);
    await vi.waitUntil(() => log.slice(before).some((l) => l.on === id && l.t === 'subscribe'));
    await tick(200);
    expect(log.slice(before).filter((l) => l.on === id && l.t === 'commits')).toEqual([]);
  });
});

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

describe('BusController.interrupt', () => {
  it('interrupt() from a respond handler starts none of the records after it; a later delivery runs', async () => {
    const { c, deliver, connId } = await setup();
    const seen: number[] = [];
    c.respond(TOPIC, (r) => {
      seen.push(r.offset);
      if (r.offset === 0) c.interrupt();
      return { n: r.offset, by: 'host' };
    });
    const id = await connId();
    deliver(id, 1, [req(0), req(1), req(2)]);
    await vi.waitUntil(() => seen.length > 0);
    deliver(id, 2, [req(3)]);
    await vi.waitUntil(() => seen.includes(3));
    expect(seen).toEqual([0, 3]);
  });

  it('interrupt() from a subscribe callback: none of the records after it; a later delivery runs', async () => {
    const { c, deliver, connId } = await setup();
    const seen: number[] = [];
    c.subscribe({
      topic: TOPIC,
      from: 'latest',
      fn: (r) => {
        seen.push(r.offset);
        if (r.offset === 0) c.interrupt();
      },
    });
    const id = await connId();
    deliver(id, 1, [req(0), req(1), req(2)]);
    await vi.waitUntil(() => seen.length > 0);
    deliver(id, 2, [req(3)]);
    await vi.waitUntil(() => seen.includes(3));
    expect(seen).toEqual([0, 3]);
  });
});

/** Every `commits` the host posts from now on, on any port. */
function commitsPosted(): () => unknown[] {
  const spy = vi.spyOn(MessagePort.prototype, 'postMessage');
  return () =>
    spy.mock.calls
      .map((call: unknown[]) => call[0])
      .filter((m) => typeof m === 'object' && m !== null && 't' in m && m.t === 'commits');
}

describe('BusController.subscribe', () => {
  it('a handler that unsubscribes gets none of the records after it in the same delivery', async () => {
    const { c, log, deliver, connId } = await setup();
    const seen: number[] = [];
    const unsubscribe = c.subscribe({
      topic: TOPIC,
      from: 'latest',
      fn: (r) => {
        seen.push(r.offset);
        if (r.offset === 0) unsubscribe();
      },
    });
    const id = await connId();
    deliver(id, 1, [req(0), req(1), req(2)]);
    await vi.waitUntil(() => log.some((l) => l.t === 'detach'));
    await tick();
    expect(seen).toEqual([0]);
  });

  it('a bus crash from a callback: none of the records after it in the same delivery', async () => {
    const { c, deliver, connId, ready } = await setup();
    const seen: number[] = [];
    c.subscribe({
      topic: TOPIC,
      from: 'latest',
      fn: (r) => {
        seen.push(r.offset);
        if (r.offset === 0) c.crash();
      },
    });
    const id = await connId();
    deliver(id, 1, [req(0), req(1), req(2)]);
    await vi.waitUntil(() => ready() === 2);
    await tick();
    expect(seen).toEqual([0]);
  });

  it('destroy() from a callback: none of the records after it in the same delivery', async () => {
    const { c, deliver, connId } = await setup();
    const seen: number[] = [];
    c.subscribe({
      topic: TOPIC,
      from: 'latest',
      fn: (r) => {
        seen.push(r.offset);
        if (r.offset === 0) c.destroy();
      },
    });
    const id = await connId();
    deliver(id, 1, [req(0), req(1), req(2)]);
    await vi.waitUntil(() => seen.length > 0);
    await tick();
    expect(seen).toEqual([0]);
  });

  it('unsubscribing on the last record of a delivery settles nothing after the detach', async () => {
    const { c, log, deliver, connId } = await setup();
    const sent = commitsPosted();
    const seen: number[] = [];
    const unsubscribe = c.subscribe({
      topic: TOPIC,
      from: 'latest',
      fn: (r) => {
        seen.push(r.offset);
        if (r.offset === 2) unsubscribe();
      },
    });
    const id = await connId();
    deliver(id, 1, [req(0), req(1), req(2)]);
    await vi.waitUntil(() => log.some((l) => l.t === 'detach'));
    await tick();
    expect(seen).toEqual([0, 1, 2]);
    expect(sent()).toEqual([]);
  });

  it('a bus crash on the last record of a delivery settles none of it on the dead connection', async () => {
    const { c, deliver, connId, ready } = await setup();
    const sent = commitsPosted();
    const seen: number[] = [];
    c.subscribe({
      topic: TOPIC,
      from: 'latest',
      fn: (r) => {
        seen.push(r.offset);
        if (r.offset === 2) c.crash();
      },
    });
    const id = await connId();
    deliver(id, 1, [req(0), req(1), req(2)]);
    await vi.waitUntil(() => ready() === 2);
    await tick();
    expect(seen).toEqual([0, 1, 2]);
    expect(sent()).toEqual([]);
  });

  it('a delivery that runs to the end is settled at its last offset', async () => {
    const { c, deliver, connId } = await setup();
    const sent = commitsPosted();
    c.subscribe({ topic: TOPIC, from: 'latest', fn: () => {} });
    const id = await connId();
    deliver(id, 1, [req(0), req(1), req(2)]);
    await vi.waitUntil(() => sent().length > 0);
    expect(sent()).toEqual([
      { v: 1, t: 'commits', p: { offsets: [{ topic: TOPIC, offset: 2, seq: 1 }] } },
    ]);
  });
});
