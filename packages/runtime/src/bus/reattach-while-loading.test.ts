// A bus restart while an isolate is still loading: the host sends `reattach`
// at once, and the bootstrap keeps the new port until the isolate has loaded.
import type { HostToIsolate, IsolateToHost } from '@isoloop/protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';

const workers: Worker[] = [];
const gates: BroadcastChannel[] = [];
afterEach(() => {
  for (const w of workers.splice(0)) w.terminate();
  for (const g of gates.splice(0)) g.close();
});

/** The isolate's end of a bus connection, and what the isolate sent on it, as `t topic`. */
function busEnd() {
  const { port1, port2 } = new MessageChannel();
  const sent: string[] = [];
  port1.addEventListener('message', (e: MessageEvent<{ t: string; p: { topic?: string } }>) => {
    sent.push(`${e.data.t} ${e.data.p.topic ?? ''}`);
  });
  port1.start();
  return { port: port2, sent };
}

/** One worker, whose isolates load until `go` is called for them. */
function host() {
  const worker = new Worker(new URL('../bootstrap.ts', import.meta.url), { type: 'module' });
  workers.push(worker);
  const ready: (string | undefined)[] = [];
  worker.addEventListener('message', (e: MessageEvent<IsolateToHost & { isolate?: string }>) => {
    if (e.data.t === 'ready') ready.push(e.data.isolate);
  });
  const send = (msg: HostToIsolate, isolate: string | undefined, port: MessagePort): void => {
    worker.postMessage(isolate === undefined ? msg : { ...msg, isolate }, [port]);
  };

  /** Starts an isolate, in the pool when named; it's still loading when this returns. */
  const add = (isolate?: string) => {
    const name = crypto.randomUUID();
    const gate = new BroadcastChannel(name);
    gates.push(gate);
    let loading = false;
    gate.addEventListener('message', () => {
      loading = true;
    });
    const src = new URL('../__fixtures__/gated.ts', import.meta.url);
    src.searchParams.set('gate', name);
    const first = busEnd();
    const p = {
      isolateId: isolate ?? 'own',
      protocol: { min: 1, max: 1 },
      renderFmt: 'none',
      config: null,
      grants: { publish: ['*'], subscribe: ['*'] },
      busPort: first.port,
      heartbeatMs: 100,
      src: src.href,
    };
    send({ v: 1, t: 'init', p }, isolate, first.port);
    return {
      first,
      /** Its module is being evaluated, so its runtime is built. */
      loading: () => vi.waitUntil(() => loading, { timeout: 5000 }),
      /** What the host sends after a bus restart; returns the new connection. */
      reattach: () => {
        const next = busEnd();
        send({ v: 1, t: 'reattach', p: { busPort: next.port } }, isolate, next.port);
        return next;
      },
      /** Lets it load, and waits until it has started. */
      go: async () => {
        gate.postMessage('go');
        await vi.waitUntil(() => ready.includes(isolate), { timeout: 5000 });
      },
    };
  };
  return { add };
}

const STARTED = ['subscribe hello', 'publish hello'];

/** Long enough for a message sent twice, or on the wrong port, to show. */
const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 100));

describe('a bus restart while an isolate loads', () => {
  it('connects it to the new bus when `reattach` comes before its runtime is built', async () => {
    const x = host().add();
    const next = x.reattach();
    await x.loading();
    await x.go();
    await vi.waitUntil(() => next.sent.length >= 2);
    await settle();
    expect(next.sent).toEqual(STARTED);
    expect(x.first.sent).toEqual([]);
  });

  it('connects it to the new bus when `reattach` comes while its module loads', async () => {
    const x = host().add();
    await x.loading();
    const next = x.reattach();
    await x.go();
    await vi.waitUntil(() => next.sent.length >= 2);
    await settle();
    expect(next.sent).toEqual(STARTED);
    expect(x.first.sent).toEqual([]);
  });

  it('uses only the last port when the bus restarts more than once, and the next one after it has started', async () => {
    const x = host().add();
    const second = x.reattach();
    await x.loading();
    const third = x.reattach();
    const last = x.reattach();
    await x.go();
    await vi.waitUntil(() => last.sent.length >= 2);
    await settle();
    expect(last.sent).toEqual(STARTED);
    for (const dead of [x.first, second, third]) expect(dead.sent).toEqual([]);

    // Neither call was answered: a later restart sends both again.
    const after = x.reattach();
    await vi.waitUntil(() => after.sent.length >= 2);
    expect(after.sent).toEqual(STARTED);
  });

  it('gives each loading pool member its own new port, beside a member that runs', async () => {
    const pool = host();
    const a = pool.add('a');
    await a.loading();
    await a.go();
    const b = pool.add('b');
    const c = pool.add('c');
    await Promise.all([b.loading(), c.loading()]);
    const [a2, b2, c2] = [a.reattach(), b.reattach(), c.reattach()];
    // A runs, so its unanswered calls move at once.
    await vi.waitUntil(() => a2.sent.length >= 2);
    expect(b2.sent).toEqual([]);
    await Promise.all([b.go(), c.go()]);
    await vi.waitUntil(() => b2.sent.length >= 2 && c2.sent.length >= 2);
    await settle();
    for (const m of [a2, b2, c2]) expect(m.sent).toEqual(STARTED);
    for (const m of [b, c]) expect(m.first.sent).toEqual([]);
  });
});
