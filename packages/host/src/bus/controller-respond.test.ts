// What a `kernel.respond` connection says to the bus, against the stand-in bus
// worker of `__fixtures__/scripted-bus.ts`.
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  HELD,
  HELD_TOO,
  REFUSED,
  TOPIC,
  cleanUp,
  gate,
  handlerLogs,
  noop,
  req,
  setup,
  tick,
} from '../__fixtures__/scripted-bus';

afterEach(cleanUp);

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
