/*
 * The bootstrap as a pool (M2c task 1): every `init` naming a member in
 * `isolate` adds that member to the same worker; messages to and from members
 * name them; each member has its own context and bus port; the beat is the
 * worker's; the worker stays open after its last member says `bye`, for the
 * host to terminate.
 */
import type { HostToIsolate, IsolateToHost } from '@isoloop/protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';

type Msg = IsolateToHost & { isolate?: string };

const workers: Worker[] = [];
afterEach(() => {
  for (const w of workers.splice(0)) w.terminate();
});

const member = new URL('../__fixtures__/pool-member.ts', import.meta.url).href;
const slowLoad = new URL('../__fixtures__/slow-load.ts', import.meta.url).href;
const tooNew = new URL('../__fixtures__/stamped-99-0.ts', import.meta.url).href;

function pool() {
  const worker = new Worker(new URL('../bootstrap.ts', import.meta.url), { type: 'module' });
  workers.push(worker);
  const got: Msg[] = [];
  const errors: string[] = [];
  worker.addEventListener('message', (e: MessageEvent<Msg>) => {
    got.push(e.data);
  });
  worker.addEventListener('error', (e) => {
    e.preventDefault();
    errors.push(e.message);
  });
  /** What arrived on each member's bus port, by member. */
  const bus = new Map<string, unknown[]>();
  const add = (
    isolate: string | undefined,
    config: unknown = null,
    src = member,
    renderFmt = 'none',
  ): void => {
    const { port1, port2 } = new MessageChannel();
    const seen: unknown[] = [];
    bus.set(isolate ?? '(own)', seen);
    port1.addEventListener('message', (e: MessageEvent<unknown>) => {
      seen.push(e.data);
    });
    port1.start();
    const init: HostToIsolate = {
      v: 1,
      t: 'init',
      ...(isolate === undefined ? {} : { isolate }),
      p: {
        isolateId: isolate ?? 'own',
        protocol: { min: 1, max: 1 },
        renderFmt,
        config,
        grants: { publish: ['*'], subscribe: ['*'] },
        busPort: port2,
        heartbeatMs: 100,
        src,
      },
    };
    worker.postMessage(init, [port2]);
  };
  const send = (msg: HostToIsolate): void => {
    worker.postMessage(msg);
  };
  return { got, errors, bus, add, send };
}

const until = (ok: () => boolean, timeout = 3000): Promise<void> =>
  vi.waitFor(
    () => {
      if (!ok()) throw new Error('not yet');
    },
    { timeout, interval: 10 },
  );

const of = (got: Msg[], t: string, isolate?: string): Msg[] =>
  got.filter((m) => m.t === t && m.isolate === isolate);

const published = (seen: unknown[] | undefined): unknown[] => {
  const values: unknown[] = [];
  for (const m of seen ?? []) {
    if (typeof m !== 'object' || m === null || Reflect.get(m, 't') !== 'publish') continue;
    const p: unknown = Reflect.get(m, 'p');
    if (typeof p === 'object' && p !== null) values.push(Reflect.get(p, 'value'));
  }
  return values;
};

describe('bootstrap as a pool', () => {
  it('starts every member named in an init, each with its own context and bus port', async () => {
    const p = pool();
    p.add('a');
    p.add('b');
    p.add('c');
    await until(() => ['a', 'b', 'c'].every((id) => of(p.got, 'ready', id).length === 1));
    await until(() => ['a', 'b', 'c'].every((id) => published(p.bus.get(id)).length > 0));
    for (const id of ['a', 'b', 'c']) expect(published(p.bus.get(id))).toEqual([id]);
    expect(of(p.got, 'ready', 'a')[0]).toEqual({
      v: 1,
      t: 'ready',
      isolate: 'a',
      p: { runtime: '@isoloop/runtime', adapter: 'vanilla', renderFmt: 'none' },
    });
  });

  it('beats once per worker, without naming a member', async () => {
    const p = pool();
    p.add('a');
    p.add('b');
    p.add('c');
    await until(() => ['a', 'b', 'c'].every((id) => of(p.got, 'ready', id).length === 1));
    const before = p.got.filter((m) => m.t === 'beat').length;
    await new Promise((r) => setTimeout(r, 1000));
    const beats = p.got.filter((m) => m.t === 'beat');
    expect(beats.every((m) => m.isolate === undefined)).toBe(true);
    // Every 100 ms for the worker: about 10 in a second, not 30 for three members.
    expect(beats.length - before).toBeGreaterThanOrEqual(5);
    expect(beats.length - before).toBeLessThanOrEqual(14);
  });

  it('a member whose start() throws reports a fatal error under its own name; the others run', async () => {
    const p = pool();
    p.add('ok');
    p.add('bad', 'throw');
    await until(() => of(p.got, 'error', 'bad').length === 1);
    expect(of(p.got, 'error', 'bad')[0]).toMatchObject({
      p: { fatal: true, message: 'start() threw: start failed in bad' },
    });
    await until(() => published(p.bus.get('ok')).length > 0);
    expect(of(p.got, 'error', 'ok')).toEqual([]);
  });

  // Both starts throw, so one that ran would report an error.
  it.each([
    ['whose render format is not the host’s', 'x@9', member, { renderFmt: 'isoloop-dom@1' }],
    ['built for a newer version', 'none', tooNew, { requires: '99.0' }],
  ])('never calls the start of a member %s (#750)', async (_, fmt, src, ready) => {
    const p = pool();
    p.add('ok');
    p.add('bad', 'throw', src, fmt);
    await until(() => of(p.got, 'ready', 'bad').length === 1);
    expect(of(p.got, 'ready', 'bad')[0]).toMatchObject({ p: ready });
    const before = of(p.got, 'beat').length;
    await until(() => of(p.got, 'beat').length > before + 1);
    expect(of(p.got, 'error', 'bad')).toEqual([]);
    expect(published(p.bus.get('ok'))).toEqual(['ok']);
  });

  it('shuts down one member at a time and leaves the worker for the host to end', async () => {
    const p = pool();
    p.add('a');
    p.add('b');
    await until(() => of(p.got, 'ready', 'a').length === 1 && of(p.got, 'ready', 'b').length === 1);
    p.send({ v: 1, t: 'shutdown', isolate: 'a', p: { reason: 'stop', graceMs: 200 } });
    await until(() => of(p.got, 'bye', 'a').length === 1);
    expect(of(p.got, 'bye', 'b')).toEqual([]);
    // The worker still beats for b.
    const before = of(p.got, 'beat').length;
    await until(() => of(p.got, 'beat').length > before + 1);
    p.send({ v: 1, t: 'shutdown', isolate: 'b', p: { reason: 'stop', graceMs: 200 } });
    await until(() => of(p.got, 'bye', 'b').length === 1);
    // Still open: the host's loader terminates a pool's worker after its last member.
    const after = of(p.got, 'beat').length;
    await until(() => of(p.got, 'beat').length > after + 1);
  });

  it('stays open while a member is still shutting down, and takes a new member meanwhile', async () => {
    const p = pool();
    p.add('slow', 'slow-shutdown');
    p.add('fast');
    await until(
      () => of(p.got, 'ready', 'slow').length === 1 && of(p.got, 'ready', 'fast').length === 1,
    );
    p.send({ v: 1, t: 'shutdown', isolate: 'slow', p: { reason: 'stop', graceMs: 1000 } });
    p.send({ v: 1, t: 'shutdown', isolate: 'fast', p: { reason: 'stop', graceMs: 0 } });
    await until(() => of(p.got, 'bye', 'fast').length === 1);
    // Out of the routing table, but its handlers still run: its bye comes.
    await until(() => of(p.got, 'bye', 'slow').length === 1);
    // A member the host adds after both left starts in the same worker.
    p.add('next');
    await until(() => of(p.got, 'ready', 'next').length === 1);
  });

  it('a restarted member is not billed what its old copy spends while it stops (#741)', async () => {
    const p = pool();
    p.add('a', 'busy-shutdown');
    await until(() => of(p.got, 'ready', 'a').length === 1);
    const from = p.got.length;
    p.send({ v: 1, t: 'shutdown', isolate: 'a', p: { reason: 'stop', graceMs: 2000 } });
    p.add('a');
    await until(() => of(p.got, 'bye', 'a').length === 1);
    // The new copy started before the old one's 200 ms of work ended.
    const order = p.got.filter((m) => m.t === 'ready' || m.t === 'bye').map((m) => m.t);
    expect(order).toEqual(['ready', 'ready', 'bye']);
    // Two beats later, every report since holds none of it.
    const beats = (): number => of(p.got, 'beat').length;
    const before = beats();
    await until(() => beats() > before + 1);
    const billed = p.got
      .slice(from)
      .reduce((ms, m) => ms + (m.t === 'beat' ? (m.p.members?.['a']?.busyMs ?? 0) : 0), 0);
    expect(billed).toBeLessThan(100);
  });

  it('never starts a member shut down while it loaded, and starts its new copy (#741)', async () => {
    const p = pool();
    p.add('a', 'old', slowLoad);
    const old = p.bus.get('a');
    p.send({ v: 1, t: 'shutdown', isolate: 'a', p: { reason: 'stop', graceMs: 1000 } });
    await until(() => of(p.got, 'bye', 'a').length === 1);
    p.add('a', 'new', slowLoad);
    await until(() => published(p.bus.get('a')).length > 0);
    const before = of(p.got, 'beat').length;
    await until(() => of(p.got, 'beat').length > before + 1);
    expect(published(p.bus.get('a'))).toEqual(['new']);
    expect(published(old)).toEqual([]);
    // One `ready`, the new copy's: both would carry the same name.
    expect(of(p.got, 'ready', 'a')).toHaveLength(1);
  });

  it('ignores an init without `isolate` once it is a pool, and one with `isolate` once it is an own worker', async () => {
    const p = pool();
    p.add('a');
    p.add(undefined);
    await until(() => of(p.got, 'ready', 'a').length === 1);
    await new Promise((r) => setTimeout(r, 300));
    expect(of(p.got, 'ready', undefined)).toEqual([]);

    const q = pool();
    q.add(undefined);
    q.add('x');
    await until(() => of(q.got, 'ready', undefined).length === 1);
    await new Promise((r) => setTimeout(r, 300));
    expect(of(q.got, 'ready', 'x')).toEqual([]);
  });

  it('freezes the built-ins in a pool: a member cannot patch them, but can still override on instances', async () => {
    const p = pool();
    p.add('a', 'patch');
    await until(() => published(p.bus.get('a')).length > 0);
    expect(published(p.bus.get('a'))).toEqual([
      { patched: false, override: 'MyError', frozen: true },
    ]);
  });

  it('lets an instance override inherited names, except the properties V8 protects, which stay plain data', async () => {
    const p = pool();
    p.add('a', 'taming');
    await until(() => published(p.bus.get('a')).length > 0);
    // The fixture lists every name that broke its expectation; the cost of
    // the protected properties is that overriding one throws in strict code.
    expect(published(p.bus.get('a'))).toEqual([
      { cannotOverride: [], canOverride: [], accessorNotData: [], frozen: true },
    ]);
  });

  it('leaves an own worker’s built-ins alone', async () => {
    const p = pool();
    p.add(undefined, 'patch');
    await until(() => published(p.bus.get('(own)')).length > 0);
    expect(published(p.bus.get('(own)'))).toEqual([
      { patched: true, override: 'MyError', frozen: false },
    ]);
  });
});
