import type { BusToHost, BusToIsolate, CallResult, HostToBus } from '@isoloop/protocol';
import { describe, expect, it, vi } from 'vitest';
import list, { counts, notes } from '../__fixtures__/contracts';
import { loadContracts, mismatchedTopics } from './load-contracts';
import { serve } from './server';
import { contracts, topic, topicConfig, unchecked } from '../contracts/topic';
import type { StoredState } from '../engine/types';
import { FakeDisk } from '../../test/fake-disk';
import { MemoryStorage } from '../engine/memory-storage';

const TOPICS = list.topics.map(topicConfig);
const noop = (): void => {};

const load = (mod: unknown, topics = TOPICS) =>
  loadContracts('mod.js', topics, () => Promise.resolve(mod));

/** The bus shell over a fake scope, with contracts that load when `release()` is called. */
function shell(inboxLimit = 2) {
  let release: () => void = noop;
  const loaded = new Promise<void>((r) => (release = r));
  const got: BusToHost[] = [];
  let onMessage: (e: MessageEvent<unknown>) => void = noop;
  serve(
    {
      postMessage: (m) => got.push(m),
      addEventListener: (_t, fn) => (onMessage = fn),
    },
    { inboxLimit, importModule: () => loaded.then(() => ({ default: list })) },
  );
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the shell only reads `data`
  const send = (msg: HostToBus): void => onMessage({ data: msg } as MessageEvent<unknown>);
  send({ v: 1, t: 'boot', p: { contractsUrl: 'x', topics: TOPICS, heartbeatMs: 1e6 } });
  return { got, send, release };
}

/** What a bus that can't load its contracts says. */
async function failedBoot(importModule: () => Promise<unknown>) {
  const got: BusToHost[] = [];
  let onMessage: (e: MessageEvent<unknown>) => void = noop;
  serve(
    { postMessage: (m) => got.push(m), addEventListener: (_t, fn) => (onMessage = fn) },
    { importModule },
  );
  const p = { contractsUrl: 'x', topics: TOPICS, heartbeatMs: 1e6 };
  onMessage(new MessageEvent('message', { data: { v: 1, t: 'boot', p } }));
  return vi.waitUntil(() => got.find((m) => m.t === 'error')?.p);
}

function isolate() {
  const { port1, port2 } = new MessageChannel();
  const inbox: BusToIsolate[] = [];
  port1.addEventListener('message', (e: MessageEvent<BusToIsolate>) => inbox.push(e.data));
  port1.start();
  const result = (id: string): CallResult | undefined =>
    inbox.find((m): m is Extract<BusToIsolate, { t: 'result' }> => m.t === 'result' && m.re === id)
      ?.p;
  return { port1, port2, inbox, result };
}

describe('bus shell', () => {
  it("passes a pool member's pool and token, and a hub's, to the broker (ADR 0023, point 36)", async () => {
    const bus = shell(10);
    bus.release();
    const hub = isolate();
    const a = isolate();
    bus.send({
      v: 1,
      t: 'attach',
      p: {
        isolateId: 'hub:p',
        grants: { publish: [], subscribe: [] },
        port: hub.port2,
        pool: 'p',
        hub: true,
      },
    });
    bus.send({
      v: 1,
      t: 'attach',
      p: {
        isolateId: 'A',
        grants: { publish: [], subscribe: ['counts.v1'] },
        port: a.port2,
        pool: 'p',
        token: 'tA',
      },
    });
    hub.port1.postMessage({
      v: 1,
      t: 'join',
      id: 'j1',
      p: { member: 'A', token: 'tA', topic: 'counts.v1' },
    });
    await vi.waitUntil(() => hub.result('j1'));
    expect(hub.result('j1')).toEqual({ ok: true, value: null });
    hub.port1.close();
    a.port1.close();
  });

  it('rejects publishes past the inbox limit while contracts load, and runs the rest after', async () => {
    const bus = shell(2);
    const a = isolate();
    bus.send({
      v: 1,
      t: 'attach',
      p: { isolateId: 'A', grants: { publish: ['*'], subscribe: [] }, port: a.port2 },
    });
    for (const id of ['p1', 'p2', 'p3'])
      a.port1.postMessage({ v: 1, t: 'publish', id, p: { topic: 'counts.v1', value: 1 } });
    await vi.waitUntil(() => a.result('p3'));
    expect(a.result('p3')).toMatchObject({ ok: false, error: { code: 'bus_unavailable' } });
    expect(a.result('p1')).toBeUndefined();
    bus.release();
    await vi.waitUntil(() => a.result('p2'));
    expect(a.result('p1')).toEqual({ ok: true, value: { offset: 0 } });
    expect(a.result('p2')).toEqual({ ok: true, value: { offset: 1 } });
    a.port1.close();
  });

  it('counts each record of a publishes against the limit while contracts load', async () => {
    const bus = shell(3);
    const a = isolate();
    bus.send({
      v: 1,
      t: 'attach',
      p: { isolateId: 'A', grants: { publish: ['*'], subscribe: [] }, port: a.port2 },
    });
    a.port1.postMessage({ v: 1, t: 'publish', id: 'p1', p: { topic: 'counts.v1', value: 1 } });
    a.port1.postMessage({
      v: 1,
      t: 'publishes',
      p: {
        records: ['p2', 'p3', 'p4'].map((id) => ({ id, topic: 'counts.v1', value: 1 })),
      },
    });
    // Room for two more after p1: p2 and p3 are held, p4 is turned away now.
    await vi.waitUntil(() => a.result('p4'));
    expect(a.result('p4')).toMatchObject({ ok: false, error: { code: 'bus_unavailable' } });
    expect(a.result('p2')).toBeUndefined();
    bus.release();
    await vi.waitUntil(() => a.inbox.some((m) => m.t === 'results'));
    const results = a.inbox.flatMap((m) => (m.t === 'results' ? m.p.results : []));
    expect(results.map((r) => [r.re, r.p])).toEqual([
      ['p2', { ok: true, value: { offset: 1 } }],
      ['p3', { ok: true, value: { offset: 2 } }],
    ]);
    expect(a.result('p1')).toEqual({ ok: true, value: { offset: 0 } });
    a.port1.close();
  });

  it('drops a port detached before contracts load', async () => {
    const bus = shell();
    const a = isolate();
    bus.send({
      v: 1,
      t: 'attach',
      p: { isolateId: 'A', grants: { publish: ['*'], subscribe: [] }, port: a.port2 },
    });
    a.port1.postMessage({ v: 1, t: 'publish', id: 'p1', p: { topic: 'counts.v1', value: 1 } });
    await new Promise((r) => setTimeout(r, 10));
    bus.send({ v: 1, t: 'detach', p: { isolateId: 'A', keepOffsets: true } });
    bus.release();
    await vi.waitUntil(() => bus.got.some((m) => m.t === 'ready'));
    await new Promise((r) => setTimeout(r, 10));
    expect(a.result('p1')).toBeUndefined();
    // Its publish never reached the log: the next record is the first.
    const b = isolate();
    bus.send({
      v: 1,
      t: 'attach',
      p: { isolateId: 'B', grants: { publish: ['*'], subscribe: [] }, port: b.port2 },
    });
    b.port1.postMessage({ v: 1, t: 'publish', id: 'p2', p: { topic: 'counts.v1', value: 2 } });
    await vi.waitUntil(() => b.result('p2'));
    expect(b.result('p2')).toEqual({ ok: true, value: { offset: 0 } });
    a.port1.close();
    b.port1.close();
  });

  it('an attach, a detach and an attach for one id before contracts load: the second port stays open (#648)', async () => {
    const bus = shell(10);
    const grants = { publish: ['*'], subscribe: ['*'] };
    const first = isolate();
    const second = isolate();
    bus.send({ v: 1, t: 'attach', p: { isolateId: 'A', grants, port: first.port2 } });
    // The stopped instance's publish is dropped with its port: it never reaches the log.
    first.port1.postMessage({ v: 1, t: 'publish', id: 'p0', p: { topic: 'counts.v1', value: 0 } });
    await new Promise((r) => setTimeout(r, 10));
    bus.send({ v: 1, t: 'detach', p: { isolateId: 'A', keepOffsets: true } });
    bus.send({ v: 1, t: 'attach', p: { isolateId: 'A', grants, port: second.port2 } });
    second.port1.postMessage({ v: 1, t: 'publish', id: 'p1', p: { topic: 'counts.v1', value: 1 } });
    bus.release();
    await vi.waitUntil(() => bus.got.some((m) => m.t === 'ready'));
    // Sent after boot: it reaches the broker only if the second port is still open.
    second.port1.postMessage({ v: 1, t: 'publish', id: 'p2', p: { topic: 'counts.v1', value: 2 } });
    await vi.waitUntil(() => second.result('p2'), { timeout: 500 }).catch(noop);
    expect(second.result('p1')).toEqual({ ok: true, value: { offset: 0 } });
    expect(second.result('p2')).toEqual({ ok: true, value: { offset: 1 } });
    expect(first.result('p0')).toBeUndefined();
    first.port1.close();
    second.port1.close();
  });

  it('a stored record that breaks the restore: a fatal error without a code, and what was held before boot is dropped (#673)', async () => {
    const saved = topic('saved.v1', {
      schema: unchecked<number>(),
      retention: { kind: 'last-n', n: 10 },
      durability: 'persistent',
    });
    const mod = contracts(saved);
    /** One record on disk for `saved.v1`, which can't be read back. */
    class Broken extends FakeDisk {
      override open(): Promise<StoredState> {
        return Promise.resolve({ topics: [{ topic: 'saved.v1', tail: 0, head: 1 }], offsets: {} });
      }
      override readSegment(): Promise<Uint8Array[]> {
        return Promise.reject(new Error('bad record'));
      }
    }
    let release: () => void = noop;
    const loaded = new Promise<void>((r) => (release = r));
    const got: BusToHost[] = [];
    let onMessage: (e: MessageEvent<unknown>) => void = noop;
    serve(
      { postMessage: (m) => got.push(m), addEventListener: (_t, fn) => (onMessage = fn) },
      {
        inboxLimit: 1,
        importModule: () => loaded.then(() => ({ default: mod })),
        storage: () => new Broken(),
      },
    );
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the shell only reads `data`
    const send = (msg: HostToBus): void => onMessage({ data: msg } as MessageEvent<unknown>);
    send({
      v: 1,
      t: 'boot',
      p: { contractsUrl: 'x', topics: mod.topics.map(topicConfig), heartbeatMs: 1e6 },
    });
    const a = isolate();
    send({
      v: 1,
      t: 'attach',
      p: { isolateId: 'A', grants: { publish: ['*'], subscribe: [] }, port: a.port2 },
    });
    release();
    await vi.waitUntil(() => got.some((m) => m.t === 'error'));
    const error = got.find((m) => m.t === 'error');
    expect(error?.p).toEqual({
      fatal: true,
      message: 'Restoring persistent topics failed: bad record',
    });
    // No code: the host restarts the bus rather than giving up on it.
    expect(error?.p).not.toHaveProperty('code');
    // The port held before boot is closed: past the limit, nothing answers.
    for (const id of ['p1', 'p2'])
      a.port1.postMessage({ v: 1, t: 'publish', id, p: { topic: 'saved.v1', value: 1 } });
    // The server takes no more control messages: past the limit, nothing answers.
    for (const id of ['h1', 'h2'])
      send({ v: 1, t: 'publish', id, p: { topic: 'saved.v1', value: 1 } });
    await new Promise((r) => setTimeout(r, 20));
    expect(a.inbox).toEqual([]);
    expect(got.filter((m) => m.t === 'result')).toEqual([]);
    a.port1.close();
  });

  it('a failed boot stops the heartbeat, so the bus no longer looks alive (#685)', async () => {
    let fail: () => void = noop;
    const failing = new Promise<never>((_r, reject) => (fail = () => reject(new Error('nope'))));
    const got: BusToHost[] = [];
    let onMessage: (e: MessageEvent<unknown>) => void = noop;
    serve(
      { postMessage: (m) => got.push(m), addEventListener: (_t, fn) => (onMessage = fn) },
      { importModule: () => failing },
    );
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the shell only reads `data`
    onMessage({
      data: { v: 1, t: 'boot', p: { contractsUrl: 'x', topics: TOPICS, heartbeatMs: 5 } },
    } as MessageEvent<unknown>);
    // It beats while the contracts load.
    await vi.waitUntil(() => got.some((m) => m.t === 'beat'));
    fail();
    await vi.waitUntil(() => got.some((m) => m.t === 'error'));
    const after = got.length;
    await new Promise((r) => setTimeout(r, 40));
    expect(got.slice(after).filter((m) => m.t === 'beat')).toEqual([]);
  });

  it('the memory fallback failing after a DOMException: a fatal error without a code, and no ready (#685)', async () => {
    const saved = topic('saved.v1', {
      schema: unchecked<number>(),
      retention: { kind: 'last-n', n: 10 },
      durability: 'persistent',
    });
    const mod = contracts(saved);
    /** One record on disk for `saved.v1`; reading it back fails as the files do. */
    class Unreadable extends FakeDisk {
      override open(): Promise<StoredState> {
        return Promise.resolve({ topics: [{ topic: 'saved.v1', tail: 0, head: 1 }], offsets: {} });
      }
      override readSegment(): Promise<Uint8Array[]> {
        return Promise.reject(new DOMException('gone', 'NotFoundError'));
      }
    }
    const warn = vi.spyOn(console, 'warn').mockImplementation(noop);
    const memoryOpen = vi
      .spyOn(MemoryStorage.prototype, 'open')
      .mockRejectedValue(new Error('no memory'));
    try {
      const got: BusToHost[] = [];
      let onMessage: (e: MessageEvent<unknown>) => void = noop;
      serve(
        { postMessage: (m) => got.push(m), addEventListener: (_t, fn) => (onMessage = fn) },
        { importModule: () => Promise.resolve({ default: mod }), storage: () => new Unreadable() },
      );
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the shell only reads `data`
      onMessage({
        data: {
          v: 1,
          t: 'boot',
          p: { contractsUrl: 'x', topics: mod.topics.map(topicConfig), heartbeatMs: 1e6 },
        },
      } as MessageEvent<unknown>);
      await vi.waitUntil(() => got.some((m) => m.t === 'error'), { timeout: 500 });
      const error = got.find((m) => m.t === 'error');
      expect(error?.p).toEqual({
        fatal: true,
        message: 'Running persistent topics in memory failed: no memory',
      });
      // No code: the host restarts the bus rather than giving up on it.
      expect(error?.p).not.toHaveProperty('code');
      expect(got.some((m) => m.t === 'ready')).toBe(false);
    } finally {
      memoryOpen.mockRestore();
      warn.mockRestore();
    }
  });
});

describe('loadContracts', () => {
  it('returns the module default export when it matches', async () => {
    await expect(load({ default: list })).resolves.toBe(list);
  });

  it('rejects a hand-built list with an isoloop.* topic: reserved_topic', async () => {
    const forged = {
      '~isoloop': 'contracts',
      topics: [{ ...notes, name: 'isoloop.route.v1' }],
      get: () => undefined,
    };
    await expect(load({ default: forged })).rejects.toMatchObject({ code: 'reserved_topic' });
  });

  it('a topic only one side lists is a mismatch', async () => {
    const loading = load({ default: contracts(notes) });
    await expect(loading).rejects.toMatchObject({ code: 'contracts_mismatch' });
    await expect(loading).rejects.toThrow('counts.v1');
    expect(mismatchedTopics(contracts(notes, counts), TOPICS)).toEqual([]);
  });

  it('a throw while importing: contracts_failed, with the reason', async () => {
    const loading = loadContracts('mod.js', TOPICS, () =>
      Promise.reject(new Error('net::ERR_FAILED')),
    );
    await expect(loading).rejects.toMatchObject({ code: 'contracts_failed' });
    await expect(loading).rejects.toThrow('ERR_FAILED');
  });

  it.each([
    ['an object with no prototype', (): unknown => Object.create(null)],
    [
      'a revoked proxy',
      () => {
        const { proxy, revoke } = Proxy.revocable({}, {});
        revoke();
        return proxy;
      },
    ],
  ])(
    '%s, thrown by the module or as its export is read: still a fatal error with a code',
    async (_name, thrown) => {
      expect(
        await failedBoot(async () => {
          await Promise.resolve();
          throw thrown();
        }),
      ).toEqual({
        fatal: true,
        code: 'contracts_failed',
        message: 'Could not import contracts from x: a value with no text',
      });
      const unreadable = {
        get '~isoloop'(): never {
          throw thrown();
        },
      };
      expect(await failedBoot(() => Promise.resolve({ default: unreadable }))).toEqual({
        fatal: true,
        code: 'contracts_invalid',
        message: 'a value with no text',
      });
    },
  );
});
