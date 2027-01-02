// A pool worker's hub (ADR 0023, points 35 to 44), against a fake bus on a
// MessageChannel: what it sends for its members, how it bills them, and
// where their errors and deliveries go.
import { describe, expect, it, vi } from 'vitest';
import type { BusToIsolate, IsolateToBus } from '@isoloop/protocol';
import { createBusy, type Busy } from '../pools/busy';
import { createPoolHub, type HubMember } from './hub';

/** A fake bus: records what the hub sends, answers calls with `answer`. */
function fakeBus(
  answer: (msg: IsolateToBus) => BusToIsolate['p'] | undefined = () => ({ ok: true, value: null }),
) {
  const { port1, port2 } = new MessageChannel();
  const got: IsolateToBus[] = [];
  port2.addEventListener('message', (e: MessageEvent<IsolateToBus>) => {
    got.push(e.data);
    const id: unknown = Reflect.get(e.data, 'id');
    const p = answer(e.data);
    if (typeof id === 'string' && p !== undefined)
      port2.postMessage({ v: 1, t: 'result', re: id, p });
  });
  port2.start();
  return { port: port1, bus: port2, got };
}

function member(
  busy: Busy,
  isolateId: string,
  token: string,
): HubMember & {
  errors: unknown[];
  deliveries: number;
} {
  const m = {
    isolateId,
    token,
    key: isolateId,
    life: busy.begin(isolateId),
    errors: [] as unknown[],
    deliveries: 0,
    delivered() {
      m.deliveries++;
    },
    onError(err: unknown) {
      m.errors.push(err);
    },
  };
  return m;
}

function setup(answer?: Parameters<typeof fakeBus>[0]) {
  const busy = createBusy();
  const hub = createPoolHub({ busy, intervalMs: 0 });
  const f = fakeBus(answer);
  f.port.addEventListener('message', (e: MessageEvent<unknown>) => {
    hub.receive(e.data);
  });
  f.port.start();
  hub.attach(f.port, false);
  const view = (topic: string, vseq: number, values: [string, unknown][]): void => {
    f.bus.postMessage({
      v: 1,
      t: 'view',
      p: {
        topic,
        vseq,
        values: values.map(([key, value], i) => ({ key, version: vseq * 10 + i, value })),
      },
    } satisfies BusToIsolate);
  };
  const sent = (t: string) => f.got.filter((m) => m.t === t);
  return { busy, hub, view, sent, f };
}

describe('a pool’s hub (ADR 0023, point 35)', () => {
  it('joins with the member’s id and token, then watches the union once', async () => {
    const { busy, hub, sent } = setup();
    const a = member(busy, 'A', 'ta');
    const b = member(busy, 'B', 'tb');
    hub.member(a)('items.v1', () => {}, { keys: ['a'] });
    hub.member(b)('items.v1', () => {}, { keys: ['b'] });
    await vi.waitUntil(() => sent('watch').length > 0 && sent('join').length === 2);
    expect(sent('join').map((m) => m.p)).toEqual([
      { member: 'A', token: 'ta', topic: 'items.v1', keys: ['a'] },
      { member: 'B', token: 'tb', topic: 'items.v1', keys: ['b'] },
    ]);
    const last = sent('watch').at(-1);
    const keys = last?.t === 'watch' ? last.p.keys : undefined;
    expect(new Set(keys)).toEqual(new Set(['a', 'b']));
  });

  it('leaves `keys` out of an unfiltered member’s join, so the bus can name it in the wide-watch warning (point 12)', async () => {
    // The bus's side, naming those members: `names the members that watch
    // every key in the wide-watch warning` in packages/bus/src/broker/hubs.test.ts.
    const { busy, hub, sent } = setup();
    const a = member(busy, 'A', 'ta');
    const b = member(busy, 'B', 'tb');
    hub.member(a)('items.v1', () => {});
    hub.member(b)('items.v1', () => {}, { keys: ['b'] });
    await vi.waitUntil(() => sent('join').length === 2);
    expect(sent('join').map((m) => m.p)).toEqual([
      { member: 'A', token: 'ta', topic: 'items.v1' },
      { member: 'B', token: 'tb', topic: 'items.v1', keys: ['b'] },
    ]);
  });

  it('counts a member’s joins until the bus answers them, and sends them again after a bus restart', async () => {
    // This bus is still loading: it answers nothing.
    const { busy, hub, sent } = setup(() => undefined);
    const a = member(busy, 'A', 'ta');
    const b = member(busy, 'B', 'tb');
    hub.member(a)('items.v1', () => {}, { keys: ['a'] });
    hub.member(a)('notes.v1', () => {});
    hub.member(b);
    await vi.waitUntil(() => sent('join').length === 2);
    expect([hub.unanswered(a), hub.unanswered(b)]).toEqual([2, 0]);
    const next = fakeBus();
    next.port.addEventListener('message', (e: MessageEvent<unknown>) => hub.receive(e.data));
    next.port.start();
    hub.attach(next.port, true);
    expect(hub.unanswered(a)).toBe(2);
    await vi.waitUntil(() => hub.unanswered(a) === 0);
    expect(next.got.filter((m) => m.t === 'join')).toHaveLength(2);
  });

  it('a member that ended has no joins in flight', async () => {
    const { busy, hub } = setup(() => undefined);
    const a = member(busy, 'A', 'ta');
    hub.member(a)('items.v1', () => {});
    hub.end(a, true);
    expect(hub.unanswered(a)).toBe(0);
  });

  it('sends `leave` for a stopped member, and none for a suspended one (point 42)', async () => {
    const { busy, hub, sent } = setup();
    const a = member(busy, 'A', 'ta');
    const b = member(busy, 'B', 'tb');
    hub.member(a)('items.v1', () => {});
    hub.member(b)('items.v1', () => {});
    await vi.waitUntil(() => sent('join').length === 2);
    hub.end(a, true);
    await vi.waitUntil(() => sent('leave').length === 1);
    expect(sent('leave')[0]?.p).toEqual({ member: 'A', token: 'ta', topic: 'items.v1' });
    hub.end(b, false);
    await new Promise((r) => setTimeout(r, 20));
    expect(sent('leave')).toHaveLength(1);
  });

  it('freezes every value it hands over, without dev (point 40)', async () => {
    const { busy, hub, view, sent } = setup();
    const a = member(busy, 'A', 'ta');
    const got: unknown[] = [];
    hub.member(a)('items.v1', (v) => {
      got.push(v.get('k'));
    });
    await vi.waitUntil(() => sent('watch').length === 1);
    view('items.v1', 1, [['k', { n: 1, inner: { m: 2 } }]]);
    await vi.waitUntil(() => got.length === 1);
    const value = got[0];
    expect(Object.isFrozen(value)).toBe(true);
    expect(Object.isFrozen(Reflect.get(Object(value), 'inner'))).toBe(true);
  });

  it('counts a view as a delivery only for the members it called (point 41)', async () => {
    const { busy, hub, view, sent } = setup();
    const a = member(busy, 'A', 'ta');
    const b = member(busy, 'B', 'tb');
    hub.member(a)('items.v1', () => {}, { keys: ['a'] });
    hub.member(b)('items.v1', () => {}, { keys: ['b'] });
    await vi.waitUntil(() => sent('watch').length > 0 && sent('join').length === 2);
    // The snapshot primes both.
    view('items.v1', 1, [
      ['a', 1],
      ['b', 1],
    ]);
    await vi.waitUntil(() => a.deliveries === 1 && b.deliveries === 1);
    view('items.v1', 2, [['a', 2]]);
    await vi.waitUntil(() => a.deliveries === 2);
    await new Promise((r) => setTimeout(r, 20));
    expect(b.deliveries).toBe(1);
  });

  it('bills applying a view to the members it concerns, and each onView to its member (point 41)', async () => {
    const { busy, hub, view, sent } = setup();
    const report = vi.spyOn(busy, 'report');
    const run = vi.spyOn(busy, 'run');
    const a = member(busy, 'A', 'ta');
    const b = member(busy, 'B', 'tb');
    hub.member(a)('items.v1', () => {}, { keys: ['a'] });
    hub.member(b)('items.v1', () => {}, { keys: ['b'] });
    await vi.waitUntil(() => sent('watch').length > 0 && sent('join').length === 2);
    view('items.v1', 1, [
      ['a', 1],
      ['b', 1],
    ]);
    await vi.waitUntil(() => a.deliveries === 1 && b.deliveries === 1);
    report.mockClear();
    run.mockClear();
    view('items.v1', 2, [['a', 2]]);
    await vi.waitUntil(() => a.deliveries === 2);
    expect(report.mock.calls.map((c) => c[0])).toEqual(['A']);
    expect(report.mock.calls[0]?.[1]).toBe(a.life);
    expect(run.mock.calls.map((c) => c[0])).toEqual([{ key: 'A', life: a.life }]);
  });

  it('sends a refused join’s error to that member alone (point 43)', async () => {
    const { busy, hub, sent } = setup((msg) =>
      msg.t === 'join' && msg.p.member === 'X'
        ? { ok: false, error: { code: 'forbidden', message: 'X may not read items.v1' } }
        : { ok: true, value: null },
    );
    const x = member(busy, 'X', 'tx');
    const a = member(busy, 'A', 'ta');
    hub.member(x)('items.v1', () => {});
    hub.member(a)('items.v1', () => {});
    await vi.waitUntil(() => sent('join').length === 2 && x.errors.length === 1);
    expect(String(x.errors[0])).toMatch(/may not read/);
    expect(a.errors).toEqual([]);
  });

  it('sends an error for the hub as a whole only to the members with a watch (point 43)', async () => {
    const { busy, hub, sent } = setup((msg) =>
      msg.t === 'watch'
        ? { ok: false, error: { code: 'bus_unavailable', message: 'the bus is down' } }
        : { ok: true, value: null },
    );
    const a = member(busy, 'A', 'ta');
    const b = member(busy, 'B', 'tb');
    hub.member(a)('items.v1', () => {});
    // B is a member of the hub, as every pool member is once it's built, with no watch.
    hub.member(b);
    await vi.waitUntil(() => sent('watch').length === 1 && a.errors.length === 1);
    expect(String(a.errors[0])).toMatch(/bus is down/);
    expect(b.errors).toEqual([]);
  });

  it('forgets an ended member’s unanswered join: not sent again after a bus restart, no error to others', async () => {
    // The old bus never answers C's join.
    const { busy, hub, sent } = setup((msg) =>
      msg.t === 'join' && msg.p.member === 'C' ? undefined : { ok: true, value: null },
    );
    const a = member(busy, 'A', 'ta');
    const c = member(busy, 'C', 'tc');
    hub.member(a)('items.v1', () => {});
    hub.member(c)('notes.v1', () => {});
    await vi.waitUntil(() => sent('join').length === 2 && sent('watch').length === 1);
    hub.end(c, true);
    const next = fakeBus();
    next.port.addEventListener('message', (e: MessageEvent<unknown>) => {
      hub.receive(e.data);
    });
    next.port.start();
    hub.attach(next.port, true);
    await vi.waitUntil(() => next.got.some((m) => m.t === 'watch'));
    await new Promise((r) => setTimeout(r, 20));
    const joins = next.got.filter((m) => m.t === 'join').map((m) => m.p);
    expect(joins).toEqual([{ member: 'A', token: 'ta', topic: 'items.v1' }]);
    expect(a.errors).toEqual([]);
    expect(c.errors).toEqual([]);
  });

  it('after a bus restart, sends each member’s join again, then the watch (point 44)', async () => {
    const { busy, hub, sent, f } = setup();
    const a = member(busy, 'A', 'ta');
    hub.member(a)('items.v1', () => {});
    await vi.waitUntil(() => sent('watch').length === 1);
    const next = fakeBus();
    next.port.addEventListener('message', (e: MessageEvent<unknown>) => {
      hub.receive(e.data);
    });
    next.port.start();
    f.got.length = 0;
    hub.attach(next.port, true);
    await vi.waitUntil(() => next.got.some((m) => m.t === 'watch'));
    const kinds = next.got.map((m) => m.t);
    expect(kinds.indexOf('join')).toBeGreaterThanOrEqual(0);
    expect(kinds.indexOf('join')).toBeLessThan(kinds.indexOf('watch'));
    expect(f.got).toEqual([]);
  });

  it('sends a join the old bus never answered again on the new one (point 44)', async () => {
    // The first bus never answers a join: it crashed with it in flight.
    const { busy, hub, sent } = setup((msg) =>
      msg.t === 'join' ? undefined : { ok: true, value: null },
    );
    const a = member(busy, 'A', 'ta');
    const got: unknown[] = [];
    hub.member(a)('items.v1', (v) => {
      got.push(v.get('k'));
    });
    await vi.waitUntil(() => sent('join').length === 1);
    const next = fakeBus();
    next.port.addEventListener('message', (e: MessageEvent<unknown>) => {
      hub.receive(e.data);
    });
    next.port.start();
    hub.attach(next.port, true);
    await vi.waitUntil(() => next.got.some((m) => m.t === 'watch'));
    expect(next.got.find((m) => m.t === 'join')?.p).toEqual({
      member: 'A',
      token: 'ta',
      topic: 'items.v1',
    });
    next.bus.postMessage({
      v: 1,
      t: 'view',
      p: { topic: 'items.v1', vseq: 1, values: [{ key: 'k', version: 1, value: 5 }] },
    } satisfies BusToIsolate);
    await vi.waitUntil(() => got.length === 1);
    expect(got).toEqual([5]);
  });
});
