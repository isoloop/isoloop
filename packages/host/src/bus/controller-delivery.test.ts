// Which records of one delivery still run once a handler ends or interrupts
// something, and what the host commits afterwards.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TOPIC, cleanUp, req, setup, tick } from '../__fixtures__/scripted-bus';

afterEach(cleanUp);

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
