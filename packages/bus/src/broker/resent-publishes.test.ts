import type { Grants } from '@isoloop/protocol';
import { describe, expect, it } from 'vitest';
import { FakeDisk } from '../../test/fake-disk';
import { connect, fakeIsolate, flush } from '../../test/memory-port';
import { Broker } from './broker';
import { DEFAULT_REQUEST_TIMEOUT_MS } from './connection';
import { TsEngine } from '../engine/ts-engine';
import { contracts, topic, unchecked } from '../contracts/topic';

const all: Grants = { publish: ['*'], subscribe: ['*'] };

describe('re-sent publishes after a bus crash (ADR 0007 step 5, M2b task 20)', () => {
  const saved = topic('saved.v1', {
    schema: unchecked<number>(),
    retention: { kind: 'last-n', n: 100 },
    durability: 'persistent',
  });
  const mem = topic('mem.v1', {
    schema: unchecked<number>(),
    retention: { kind: 'last-n', n: 100 },
  });
  const ask = topic('ask.v1', {
    schema: unchecked<number>(),
    reply: unchecked<number>(),
    retention: { kind: 'last-n', n: 100 },
    durability: 'persistent',
  });
  /** Requestable, with a reply schema that takes only numbers. Its output for `-1` can't be copied. */
  const strict = topic('strict.ask.v1', {
    schema: unchecked<number>(),
    reply: {
      '~standard': {
        version: 1,
        vendor: 'test',
        validate: (v: unknown) =>
          typeof v === 'number'
            ? { value: v === -1 ? () => v : v }
            : { issues: [{ message: 'a number', path: [] }] },
      },
    },
    retention: { kind: 'last-n', n: 100 },
    durability: 'persistent',
  });
  const list = contracts(saved, mem, ask, strict);

  /** A bus on `disk`, restored from what the last one wrote, as after a crash. */
  async function boot(disk: FakeDisk, timers?: { set: (fn: () => void, ms: number) => void }) {
    const engine = new TsEngine({ storage: disk });
    // Timers given are request timeouts only: no delivery window among them.
    const broker = new Broker({
      contracts: list,
      engine,
      ...(timers ? { timers, delivery: { windowMs: 0 } } : {}),
    });
    await engine.restore(await disk.open());
    return broker;
  }

  it('a publish the old bus wrote but never answered is answered with its offset, not appended again', async () => {
    const disk = new FakeDisk();
    const before = await boot(disk);
    const a = connect(before, 'A', all);
    // Written and flushed; then the bus dies before the isolate reads the answer.
    await a.call('publish', { topic: 'saved.v1', value: 1, epoch: 9, seq: 1 });
    await a.call('publish', { topic: 'saved.v1', value: 2, epoch: 9, seq: 2 });

    const after = await boot(disk);
    const again = fakeIsolate('A');
    after.attach('A', all, again.port, { reattach: true });
    expect(await again.call('publish', { topic: 'saved.v1', value: 2, epoch: 9, seq: 2 })).toEqual({
      ok: true,
      value: { offset: 1 },
    });
    // A publish it hadn't written yet is appended.
    expect(await again.call('publish', { topic: 'saved.v1', value: 3, epoch: 9, seq: 3 })).toEqual({
      ok: true,
      value: { offset: 2 },
    });
    const reader = connect(after, 'R', all);
    await reader.call('subscribe', { topic: 'saved.v1', from: 'earliest' });
    expect(reader.values('saved.v1')).toEqual([1, 2, 3]);
  });

  it('the same seq from another producer, or a new epoch, is a new record', async () => {
    const disk = new FakeDisk();
    const broker = await boot(disk);
    const a = connect(broker, 'A', all);
    const b = connect(broker, 'B', all);
    await a.call('publish', { topic: 'saved.v1', value: 1, epoch: 1, seq: 1 });
    expect(await b.call('publish', { topic: 'saved.v1', value: 1, epoch: 1, seq: 1 })).toEqual({
      ok: true,
      value: { offset: 1 },
    });
    expect(await a.call('publish', { topic: 'saved.v1', value: 1, epoch: 2, seq: 1 })).toEqual({
      ok: true,
      value: { offset: 2 },
    });
  });

  it('host publishes are deduplicated the same way, with the host as producer', async () => {
    const disk = new FakeDisk();
    await (
      await boot(disk)
    ).publish({ kind: 'host' }, 'saved.v1', undefined, 5, { epoch: 4, seq: 1 });
    const after = await boot(disk);
    expect(
      await after.publish({ kind: 'host' }, 'saved.v1', undefined, 5, { epoch: 4, seq: 1 }),
    ).toEqual({ ok: true, value: { offset: 0 } });
    const reader = connect(after, 'R', all);
    await reader.call('subscribe', { topic: 'saved.v1', from: 'earliest' });
    expect(reader.values('saved.v1')).toEqual([5]);
  });

  it('memory topics skip the check: their log is gone after a crash anyway', async () => {
    const broker = await boot(new FakeDisk());
    const a = connect(broker, 'A', all);
    await a.call('publish', { topic: 'mem.v1', value: 1, epoch: 1, seq: 1 });
    expect(await a.call('publish', { topic: 'mem.v1', value: 1, epoch: 1, seq: 1 })).toEqual({
      ok: true,
      value: { offset: 1 },
    });
  });

  it('a re-sent request already on disk gets the reply to the original record', async () => {
    const disk = new FakeDisk();
    const before = await boot(disk);
    const asker = connect(before, 'A', all);
    asker.send({
      v: 1,
      t: 'request',
      id: 'r1',
      p: { topic: 'ask.v1', value: 2, timeoutMs: 5000, epoch: 1, seq: 1 },
    });
    await disk.flush();
    await flush();

    const after = await boot(disk);
    const again = fakeIsolate('A');
    after.attach('A', all, again.port, { reattach: true });
    const answer = again.call('request', {
      topic: 'ask.v1',
      value: 2,
      timeoutMs: 5000,
      epoch: 1,
      seq: 1,
    });
    const responder = connect(after, 'S', all);
    await responder.call('subscribe', { topic: 'ask.v1', from: 'earliest' });
    expect(responder.records('ask.v1').map((r) => r.offset)).toEqual([0]);
    await responder.call('reply', { topic: 'ask.v1', offset: 0, value: 4 });
    expect(await answer).toEqual({ ok: true, value: 4 });
  });

  /**
   * A bus that died after delivering request `name`@0 from A to S, before S
   * answered; S had committed nothing. Returns the new bus, restored from
   * disk, with A reattached but not yet re-sending.
   */
  async function crashedWithRequest(name = 'ask.v1') {
    const timers: { fn: () => void; ms: number }[] = [];
    const disk = new FakeDisk();
    const before = await boot(disk);
    const responder = connect(before, 'S', all);
    await responder.call('subscribe', { topic: name, from: 'earliest' });
    connect(before, 'A', all).send({
      v: 1,
      t: 'request',
      id: 'r1',
      p: { topic: name, value: 2, timeoutMs: 5000, epoch: 1, seq: 1 },
    });
    await disk.flush();
    await flush();
    expect(responder.records(name).map((r) => r.offset)).toEqual([0]);

    const after = await boot(disk, { set: (fn, ms) => void timers.push({ fn, ms }) });
    const a = fakeIsolate('A');
    after.attach('A', all, a.port, { reattach: true });
    /** A's re-send of its request, as its bus client sends it after the restart. */
    const resend = (timeoutMs = 5000) =>
      a.call('request', { topic: name, value: 2, timeoutMs, epoch: 1, seq: 1 });
    /** An isolate on the new bus, subscribed to `name` from the start. */
    const responder2 = async (id: string, reattach: boolean) => {
      const iso = fakeIsolate(id);
      after.attach(id, all, iso.port, { reattach });
      await iso.call('subscribe', { topic: name, from: 'earliest' });
      return iso;
    };
    /** Fires the pending timers set for `ms` (all of them without it), as if they ran out. */
    const expire = (ms?: number) => {
      for (const t of timers.filter((x) => ms === undefined || x.ms === ms)) {
        timers.splice(timers.indexOf(t), 1);
        t.fn();
      }
    };
    return { after, a, resend, responder2, expire };
  }

  /** As {@link crashedWithRequest}, with S reattached and the request delivered to it again. */
  async function deliveredThenCrashed(name = 'ask.v1') {
    const bus = await crashedWithRequest(name);
    const s = await bus.responder2('S', true);
    expect(s.records(name).map((r) => r.offset)).toEqual([0]);
    return { ...bus, s };
  }

  it('a request delivered again before the caller re-sends it can be answered after the re-send', async () => {
    const { s, resend } = await deliveredThenCrashed();
    const answer = resend();
    await flush();
    expect(await s.call('reply', { topic: 'ask.v1', offset: 0, value: 4 })).toEqual({
      ok: true,
      value: { delivered: true },
    });
    expect(await answer).toEqual({ ok: true, value: 4 });
  });

  it('a reply to a request delivered again, sent before the caller re-sends it, reaches the caller', async () => {
    const { s, resend } = await deliveredThenCrashed();
    // The broker holds the answer; the caller isn't there to get it yet.
    expect(await s.call('reply', { topic: 'ask.v1', offset: 0, value: 4 })).toEqual({
      ok: true,
      value: { delivered: false },
    });
    expect(await resend()).toEqual({ ok: true, value: 4 });
    expect(await s.call('reply', { topic: 'ask.v1', offset: 0, value: 5 })).toMatchObject({
      error: { code: 'already_replied' },
    });
  });

  it('an invalid reply before the re-send fails for the responder, and the re-send gets reply_invalid', async () => {
    const { s, resend } = await deliveredThenCrashed('strict.ask.v1');
    expect(
      await s.call('reply', { topic: 'strict.ask.v1', offset: 0, value: 'four' }),
    ).toMatchObject({ ok: false, error: { code: 'invalid' } });
    expect(await resend()).toMatchObject({ ok: false, error: { code: 'reply_invalid' } });
    expect(await s.call('reply', { topic: 'strict.ask.v1', offset: 0, value: 4 })).toMatchObject({
      error: { code: 'already_replied' },
    });
  });

  it("a reply that can't be copied, before the re-send: the re-send gets reply_invalid", async () => {
    const { s, resend } = await deliveredThenCrashed('strict.ask.v1');
    // Nobody to send it to yet, so nothing has tried to copy it.
    expect(await s.call('reply', { topic: 'strict.ask.v1', offset: 0, value: -1 })).toEqual({
      ok: true,
      value: { delivered: false },
    });
    expect(await resend()).toMatchObject({ ok: false, error: { code: 'reply_invalid' } });
  });

  it("the re-send's timeout replaces the one the early delivery set", async () => {
    const { s, resend, expire } = await deliveredThenCrashed();
    const answer = resend(60_000);
    await flush();
    expire(DEFAULT_REQUEST_TIMEOUT_MS); // the early delivery's timer, now superseded
    expect(await s.call('reply', { topic: 'ask.v1', offset: 0, value: 4 })).toEqual({
      ok: true,
      value: { delivered: true },
    });
    expect(await answer).toEqual({ ok: true, value: 4 });
  });

  it('a request this bus wrote still answers a reply after its timeout with timeout', async () => {
    const { s, a, responder2, expire } = await deliveredThenCrashed();
    a.send({ v: 1, t: 'request', id: 'r2', p: { topic: 'ask.v1', value: 3, timeoutMs: 5000 } });
    await flush();
    expect(s.records('ask.v1').map((r) => r.offset)).toEqual([0, 1]);
    expire();
    for (const offset of [0, 1]) {
      // oxlint-disable-next-line no-await-in-loop -- one reply at a time
      expect(await s.call('reply', { topic: 'ask.v1', offset, value: 4 })).toMatchObject({
        error: { code: 'timeout' },
      });
    }
    // Delivered again on another reattached connection: still expired.
    const later = await responder2('L', true);
    expect(later.records('ask.v1').map((r) => r.offset)).toEqual([0, 1]);
    for (const offset of [0, 1]) {
      // oxlint-disable-next-line no-await-in-loop -- one reply at a time
      expect(await later.call('reply', { topic: 'ask.v1', offset, value: 4 })).toMatchObject({
        error: { code: 'timeout' },
      });
    }
    expect(a.inbox.filter((m) => m.t === 'result')).toEqual([]);
  });

  it('a request answered on this bus after the restart is not opened again by a later delivery', async () => {
    const { a, resend, responder2, expire } = await crashedWithRequest();
    const answer = resend();
    await flush();
    const s = await responder2('S', true);
    expect(await s.call('reply', { topic: 'ask.v1', offset: 0, value: 4 })).toMatchObject({
      ok: true,
    });
    expect(await answer).toEqual({ ok: true, value: 4 });
    expire();
    const s2 = await responder2('S2', true);
    expect(await s2.call('reply', { topic: 'ask.v1', offset: 0, value: 999 })).toMatchObject({
      ok: false,
      error: { code: 'timeout' },
    });
    expect(a.inbox.filter((m) => m.t === 'result')).toHaveLength(1);
  });

  it('a new connection that reads a request from before the restart still gets timeout', async () => {
    const { responder2 } = await crashedWithRequest();
    const fresh = await responder2('F', false);
    expect(fresh.records('ask.v1').map((r) => r.offset)).toEqual([0]);
    expect(await fresh.call('reply', { topic: 'ask.v1', offset: 0, value: 4 })).toMatchObject({
      ok: false,
      error: { code: 'timeout' },
    });
  });
});
