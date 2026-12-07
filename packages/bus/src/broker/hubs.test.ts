/*
 * Pools' hubs in the bus (ADR 0023, points 35 to 38, 42, 44 and 48): one hub
 * connection per pool watches for its members, who join and leave by name and
 * instance token, each with its own grant.
 */
import type { BusToIsolate, CallResult, Grants } from '@isoloop/protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flush, fakeIsolate, type FakeIsolate } from '../../test/memory-port';
import { TsEngine } from '../engine/ts-engine';
import { contracts, topic, unchecked } from '../contracts/topic';
import { Broker } from './broker';
import { SNAPSHOT_GRACE_MS, WIDE_WATCH_KEYS } from './watch';

const prices = topic('prices.v1', {
  schema: unchecked<number>(),
  retention: { kind: 'last-n', n: 5_000 },
});
const secret = topic('secret.v1', {
  schema: unchecked<number>(),
  retention: { kind: 'last-n', n: 10 },
});

const all: Grants = { publish: ['*'], subscribe: ['*'] };
const pricesOnly: Grants = { publish: [], subscribe: ['prices.v1'] };

function setup() {
  let now = 0;
  const timers: { fn: () => void; at: number }[] = [];
  const woken: [string, string][] = [];
  const broker = new Broker({
    contracts: contracts(prices, secret),
    engine: new TsEngine({ now: () => now }),
    now: () => now,
    dev: true,
    timers: { set: (fn, ms) => void timers.push({ fn, at: now + ms }) },
    onWake: (id, t) => woken.push([id, t]),
  });
  const pub = (t: string, key: string | undefined, value: number) =>
    broker.publish({ kind: 'host' }, t, key, value);
  const tick = (ms: number) => {
    now += ms;
    for (const t of timers.splice(0)) {
      if (t.at <= now) t.fn();
      else timers.push(t);
    }
  };
  /** Attaches pool `pool`'s hub. */
  const hub = (pool = 'p', opts: { reattach?: boolean } = {}): FakeIsolate => {
    const iso = fakeIsolate(`hub:${pool}`);
    broker.attach(iso.id, all, iso.port, { hub: true, pool, ...opts });
    return iso;
  };
  /** Attaches the member `id` of `pool`, instance `token`. */
  const member = (id: string, token: string, grants = all, pool = 'p'): FakeIsolate => {
    const iso = fakeIsolate(id);
    broker.attach(id, grants, iso.port, { pool, token });
    return iso;
  };
  const stats = (t: string) => broker.stats().watches.find((w) => w.topic === t);
  return { broker, pub, tick, hub, member, woken, stats };
}

type View = Extract<BusToIsolate, { t: 'view' }>['p'];

const views = (iso: FakeIsolate, t: string): View[] =>
  iso.inbox.flatMap((m) => (m.t === 'view' && m.p.topic === t ? [m.p] : []));

const byKey = (v: View | undefined): Record<string, unknown> =>
  Object.fromEntries((v?.values ?? []).map((x) => [String(x.key), x.value]));

const seen = async (iso: FakeIsolate, t: string): Promise<void> => {
  const v = views(iso, t).at(-1);
  if (!v) return;
  iso.send({ v: 1, t: 'commits', p: { offsets: [], seen: [{ topic: t, vseq: v.vseq }] } });
  await flush();
};

/** Sends a call without waiting, and returns how to read its answer later. */
function send(iso: FakeIsolate, t: 'join' | 'leave', p: Record<string, unknown>, id: string) {
  iso.send({ v: 1, t, id, p });
  return (): CallResult | undefined =>
    iso.inbox.flatMap((m) => (m.t === 'result' && m.re === id ? [m.p] : []))[0];
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('pool hubs', () => {
  it('labels the hub’s ports row with its pool, and no member’s', () => {
    const { broker, hub, member } = setup();
    const h = hub('p');
    member('A', 't1');
    const rows = broker.stats().ports;
    expect(rows.find((r) => r.isolate === h.id)).toMatchObject({ hub: 'p' });
    expect(rows.find((r) => r.isolate === 'A')).not.toHaveProperty('hub');
  });

  it('runs one watch for the members: views go to the hub, not to the members', async () => {
    const { pub, hub, member, stats } = setup();
    await pub('prices.v1', 'a', 1);
    await pub('prices.v1', 'b', 2);
    const h = hub();
    const a = member('A', 'tA');
    const b = member('B', 'tB');
    const ok = { ok: true, value: null };
    expect(
      await h.call('join', { member: 'A', token: 'tA', topic: 'prices.v1', keys: ['a'] }),
    ).toEqual(ok);
    expect(
      await h.call('join', { member: 'B', token: 'tB', topic: 'prices.v1', keys: ['b'] }),
    ).toEqual(ok);
    expect(await h.call('watch', { topic: 'prices.v1', keys: ['a', 'b'] })).toEqual(ok);
    expect(byKey(views(h, 'prices.v1').at(-1))).toEqual({ a: 1, b: 2 });
    expect(views(a, 'prices.v1')).toEqual([]);
    expect(views(b, 'prices.v1')).toEqual([]);
    // The hub is one watch; its members are a figure of their own (point 48).
    expect(stats('prices.v1')).toMatchObject({ watches: 1, members: 2 });
  });

  it('refuses a hub watch of a topic no member has joined', async () => {
    const { hub } = setup();
    const h = hub();
    const r = await h.call('watch', { topic: 'prices.v1' });
    expect(r).toMatchObject({ ok: false, error: { code: 'forbidden' } });
  });

  it('refuses join and leave from a connection that is not a hub', async () => {
    const { member } = setup();
    const a = member('A', 'tA');
    const r = await a.call('join', { member: 'A', token: 'tA', topic: 'prices.v1' });
    expect(r).toMatchObject({ ok: false, error: { code: 'invalid' } });
    const l = await a.call('leave', { member: 'A', token: 'tA', topic: 'prices.v1' });
    expect(l).toMatchObject({ ok: false, error: { code: 'invalid' } });
  });

  it('holds a join whose member is not attached yet, and answers it at the attach', async () => {
    const { hub, member, stats } = setup();
    const h = hub();
    const answer = send(h, 'join', { member: 'A', token: 'tA', topic: 'prices.v1' }, 'j1');
    await flush();
    expect(answer()).toBeUndefined();
    // Held, so the hub may already watch the topic for it.
    expect(await h.call('watch', { topic: 'prices.v1' })).toEqual({ ok: true, value: null });
    member('A', 'tA');
    await flush();
    expect(answer()).toEqual({ ok: true, value: null });
    expect(stats('prices.v1')?.members).toBe(1);
  });

  it('refuses a held join at the attach when the member has no grant, and ends the watch', async () => {
    const { hub, member, pub } = setup();
    const h = hub();
    const answer = send(h, 'join', { member: 'A', token: 'tA', topic: 'secret.v1' }, 'j1');
    await h.call('watch', { topic: 'secret.v1' });
    const before = views(h, 'secret.v1').length;
    member('A', 'tA', pricesOnly);
    await flush();
    expect(answer()).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    await seen(h, 'secret.v1');
    await pub('secret.v1', 'x', 1);
    await flush();
    expect(views(h, 'secret.v1')).toHaveLength(before);
  });

  it('refuses one member without a grant while the others carry on', async () => {
    const { pub, hub, member, stats } = setup();
    const h = hub();
    member('A', 'tA');
    member('B', 'tB', { publish: [], subscribe: [] });
    expect(await h.call('join', { member: 'A', token: 'tA', topic: 'prices.v1' })).toEqual({
      ok: true,
      value: null,
    });
    const r = await h.call('join', { member: 'B', token: 'tB', topic: 'prices.v1' });
    expect(r).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    await h.call('watch', { topic: 'prices.v1' });
    await seen(h, 'prices.v1');
    await pub('prices.v1', 'a', 7);
    await flush();
    expect(byKey(views(h, 'prices.v1').at(-1))).toEqual({ a: 7 });
    expect(stats('prices.v1')?.members).toBe(1);
  });

  it('answers unknown_topic for a join of a topic the contracts lack', async () => {
    const { hub, member } = setup();
    const h = hub();
    member('A', 'tA');
    const r = await h.call('join', { member: 'A', token: 'tA', topic: 'nope.v1' });
    expect(r).toMatchObject({ ok: false, error: { code: 'unknown_topic' } });
  });

  it("ignores an old instance's late leave, and refuses its late join", async () => {
    const { broker, pub, hub, member, stats } = setup();
    const h = hub();
    member('A', 't1');
    await h.call('join', { member: 'A', token: 't1', topic: 'prices.v1' });
    // A restarts under the same name: the new instance has its own token.
    member('A', 't2');
    await h.call('join', { member: 'A', token: 't2', topic: 'prices.v1' });
    await h.call('watch', { topic: 'prices.v1' });
    expect(await h.call('leave', { member: 'A', token: 't1', topic: 'prices.v1' })).toEqual({
      ok: true,
      value: null,
    });
    expect(stats('prices.v1')?.members).toBe(1);
    await seen(h, 'prices.v1');
    await pub('prices.v1', 'a', 3);
    await flush();
    expect(byKey(views(h, 'prices.v1').at(-1))).toEqual({ a: 3 });
    const late = await h.call('join', { member: 'A', token: 't1', topic: 'prices.v1' });
    expect(late).toMatchObject({ ok: false, error: { code: 'not_found' } });
    void broker;
  });

  it('drops a held join when its member instance is detached before attaching', async () => {
    const { broker, hub, member } = setup();
    const h = hub();
    member('A', 't1');
    // A join for the next instance, which the old instance's detach doesn't touch…
    const next = send(h, 'join', { member: 'A', token: 't2', topic: 'prices.v1' }, 'j2');
    broker.detach('A', true);
    await flush();
    expect(next()).toBeUndefined();
    // …and a join for the detached instance, which is refused.
    const old = await h.call('join', { member: 'A', token: 't1', topic: 'prices.v1' });
    expect(old).toMatchObject({ ok: false, error: { code: 'not_found' } });
    member('A', 't2');
    await flush();
    expect(next()).toEqual({ ok: true, value: null });
  });

  it("ends the hub's watch of a topic when its last member leaves", async () => {
    const { pub, hub, member, stats } = setup();
    const h = hub();
    member('A', 'tA');
    member('B', 'tB');
    await h.call('join', { member: 'A', token: 'tA', topic: 'prices.v1' });
    await h.call('join', { member: 'B', token: 'tB', topic: 'prices.v1' });
    await h.call('watch', { topic: 'prices.v1' });
    await h.call('leave', { member: 'A', token: 'tA', topic: 'prices.v1' });
    await seen(h, 'prices.v1');
    await pub('prices.v1', 'a', 1);
    await flush();
    const n = views(h, 'prices.v1').length;
    expect(byKey(views(h, 'prices.v1').at(-1))).toEqual({ a: 1 });
    await h.call('leave', { member: 'B', token: 'tB', topic: 'prices.v1' });
    await seen(h, 'prices.v1');
    await pub('prices.v1', 'a', 2);
    await flush();
    expect(views(h, 'prices.v1')).toHaveLength(n);
    expect(stats('prices.v1')).toMatchObject({ watches: 0 });
    expect(stats('prices.v1')?.members).toBeUndefined();
  });

  it("ends the hub's watch when its last member is detached", async () => {
    const { broker, pub, hub, member } = setup();
    const h = hub();
    member('A', 'tA');
    await h.call('join', { member: 'A', token: 'tA', topic: 'prices.v1' });
    await h.call('watch', { topic: 'prices.v1' });
    await seen(h, 'prices.v1');
    const n = views(h, 'prices.v1').length;
    broker.detach('A', true);
    await pub('prices.v1', 'a', 1);
    await flush();
    expect(views(h, 'prices.v1')).toHaveLength(n);
  });

  it("turns a suspending member's joins into sleeper entries under its own id, keys included", async () => {
    const { broker, pub, hub, member, woken } = setup();
    const h = hub();
    member('A', 'tA');
    member('B', 'tB');
    await h.call('join', { member: 'A', token: 'tA', topic: 'prices.v1', keys: ['a'] });
    await h.call('join', { member: 'B', token: 'tB', topic: 'prices.v1' });
    await h.call('watch', { topic: 'prices.v1' });
    // Suspending, the hub sends no leave: each member's detach carries the sleep.
    broker.detach('A', true, { wake: true, suspended: true });
    broker.detach('B', true, { wake: false, suspended: true }); // visual: woken when shown
    broker.detach('hub:p', true); // the pool ends: plain
    await pub('prices.v1', 'b', 1);
    await flush();
    expect(woken).toEqual([]);
    await pub('prices.v1', 'a', 2);
    await flush();
    expect(woken).toEqual([['A', 'prices.v1']]);
  });

  it("keeps the topic's snapshot map past the grace while a suspended member had joined it", async () => {
    const { broker, pub, hub, member, tick } = setup();
    await pub('prices.v1', 'a', 1);
    const h = hub();
    member('A', 'tA');
    await h.call('join', { member: 'A', token: 'tA', topic: 'prices.v1' });
    await h.call('watch', { topic: 'prices.v1' });
    broker.detach('A', true, { wake: true, suspended: true });
    broker.detach('hub:p', true);
    tick(SNAPSHOT_GRACE_MS * 10);
    expect(broker.watchSnapshotKeys('prices.v1')).toBe(1);
    // Woken: A attaches again, which releases the map to the grace.
    member('A', 'tA2');
    tick(SNAPSHOT_GRACE_MS + 1);
    expect(broker.watchSnapshotKeys('prices.v1')).toBeUndefined();
  });

  it('takes joins before the watch after a bus restart; a memory topic ignores have (point 23)', async () => {
    const { pub, hub, member } = setup();
    await pub('prices.v1', 'a', 1); // offset 0
    await pub('prices.v1', 'b', 2); // offset 1
    const h = hub('p', { reattach: true });
    member('A', 'tA');
    // The joins go first (point 44), then the watch with what the hub holds.
    expect(await h.call('join', { member: 'A', token: 'tA', topic: 'prices.v1' })).toEqual({
      ok: true,
      value: null,
    });
    const r = await h.call('watch', {
      topic: 'prices.v1',
      have: [
        ['a', 0],
        ['b', 0],
      ],
    });
    expect(r).toEqual({ ok: true, value: null });
    // A memory topic the new bus may not have kept: every key again, as for any connection.
    expect(byKey(views(h, 'prices.v1').at(-1))).toEqual({ a: 1, b: 2 });
  });

  it('names the members that watch every key in the wide-watch warning', async () => {
    const { pub, hub, member } = setup();
    await Promise.all(
      Array.from({ length: WIDE_WATCH_KEYS + 1 }, (_, i) => pub('prices.v1', `k${i}`, i)),
    );
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const h = hub();
    member('A', 'tA');
    member('B', 'tB');
    await h.call('join', { member: 'A', token: 'tA', topic: 'prices.v1' });
    await h.call('join', { member: 'B', token: 'tB', topic: 'prices.v1', keys: ['k1'] });
    await h.call('watch', { topic: 'prices.v1' });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.[0]).toContain(
      'isolate "A" in pool "p" watches every key of "prices.v1"',
    );
  });

  it('forgets a pool when its hub is detached: a new hub starts with no joins', async () => {
    const { broker, hub, member, stats } = setup();
    const h = hub();
    member('A', 'tA');
    await h.call('join', { member: 'A', token: 'tA', topic: 'prices.v1' });
    await h.call('watch', { topic: 'prices.v1' });
    broker.detach('hub:p', true);
    const h2 = hub();
    const r = await h2.call('watch', { topic: 'prices.v1' });
    expect(r).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(stats('prices.v1')?.members).toBeUndefined();
  });
});
