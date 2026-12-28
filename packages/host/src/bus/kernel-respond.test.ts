// `kernel.respond`: the host answers requestable topics, against the real bus
// worker, with callers on the host and in isolates on the real runtime.
import { routeTopic } from '@isoloop/protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';
import list, {
  go,
  out,
  page,
  saved,
  told,
  tool,
  type Answer,
  type Outcome,
  type Page,
} from '../__fixtures__/respond-contracts';
import { BusError, createKernel, type Kernel, type KernelConfig } from '../index';

const worker = (path: string): string =>
  `${new URL(path, import.meta.url).href}?worker_file&type=module`;
const busWorker = worker('../../../bus/src/worker.ts');
const bootstrap = worker('../../../runtime/src/bootstrap.ts');
const contractsUrl = new URL('../__fixtures__/respond-contracts.ts', import.meta.url).href;
const src = new URL('../__fixtures__/respond-isolate.ts', import.meta.url).href;

const kernels: Kernel[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(kernels.splice(0).map((k) => k.destroy()));
  // The persistent topic lives in this origin's OPFS: start every test empty.
  const origin = await navigator.storage.getDirectory();
  await vi.waitUntil(() =>
    origin.removeEntry('isoloop', { recursive: true }).then(
      () => true,
      (e: unknown) => e instanceof DOMException && e.name === 'NotFoundError',
    ),
  );
});

function setup(extra: Partial<KernelConfig> = {}): Kernel {
  const kernel = createKernel({
    contracts: { url: contractsUrl, list },
    workers: { isolateBootstrap: bootstrap, bus: busWorker },
    supervisor: { backoff: { initialMs: 50 } },
    ...extra,
  });
  kernels.push(kernel);
  return kernel;
}

/** The outcomes the calling isolate publishes on `out`. */
function outcomes(kernel: Kernel): Outcome[] {
  const got: Outcome[] = [];
  kernel.subscribe(out, (r) => got.push(r.value));
  return got;
}

const rejection = async (p: Promise<unknown>): Promise<BusError> => {
  const e: unknown = await p.then(
    () => undefined,
    (x: unknown) => x,
  );
  if (!(e instanceof BusError)) throw new Error(`expected a BusError, got ${String(e)}`);
  return e;
};

const thrown = (fn: () => unknown): BusError => {
  try {
    fn();
  } catch (e) {
    if (e instanceof BusError) return e;
    throw e;
  }
  throw new Error('respond did not throw');
};

const answer =
  (by: string) =>
  (v: Page): Answer => ({ n: v.n, by });

function gate() {
  let open!: () => void;
  const promise = new Promise<void>((r) => {
    open = r;
  });
  return { promise, open };
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/**
 * Resolves once the bus worker has loaded its contracts and answers: a
 * publish on a topic no test reads. A test waits for it before its first
 * short timeout or `waitUntil` window, so a slow bus start (a cold module
 * cache) doesn't use that window up before the handler or isolate runs.
 */
const busUp = (kernel: Kernel): Promise<void> => kernel.publish(told, -1);

/** The code of a `BusError`, or `undefined` for anything else. */
const codeOf = (e: unknown): string | undefined => (e instanceof BusError ? e.code : undefined);

describe('kernel.respond: the call', () => {
  it('answers with what the handler returns; the handler gets the value, id, from, via, key and a signal', async () => {
    const kernel = setup();
    const seen: { value: Page; id: string; signal: AbortSignal }[] = [];
    kernel.respond(page, (value, req) => {
      seen.push({ value, ...req });
      return value.n === 2 ? Promise.resolve({ n: 2, by: 'async' }) : { n: value.n, by: 'host' };
    });
    expect(await kernel.request(page, { n: 1 }, { key: 'k1', via: 'mcp' })).toEqual({
      n: 1,
      by: 'host',
    });
    expect(await kernel.request(page, { n: 2 })).toEqual({ n: 2, by: 'async' });
    expect(seen).toMatchObject([
      { value: { n: 1 }, from: 'host', via: 'mcp', key: 'k1' },
      { value: { n: 2 }, from: 'host', via: undefined, key: undefined },
    ]);
    const [first] = seen;
    expect(typeof first?.id).toBe('string');
    expect(first?.signal).toBeInstanceOf(AbortSignal);
    expect(first?.signal.aborted).toBe(false);
  });

  it('counts for no_responder from respond until off()', async () => {
    const kernel = setup();
    const none = await rejection(kernel.request(page, { n: 0 }));
    expect(none.code).toBe('no_responder');
    expect(none.message).toMatch(/host responder/);
    const off = kernel.respond(page, answer('host'));
    expect(await kernel.request(page, { n: 1 })).toEqual({ n: 1, by: 'host' });
    off();
    expect((await rejection(kernel.request(page, { n: 2 }))).code).toBe('no_responder');
  });

  it('checks the topic as kernel.request does, in its order, throwing at once and registering nothing', async () => {
    const bare = createKernel({ workers: { isolateBootstrap: bootstrap } });
    kernels.push(bare);
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the route topic has no reply; respond must refuse it anyway
    const route = routeTopic as unknown as typeof page;
    expect(thrown(() => bare.respond(route, answer('x'))).code).toBe('forbidden');
    expect(thrown(() => bare.respond(page, answer('x'))).code).toBe('bus_unavailable');

    const kernel = setup();
    expect(thrown(() => kernel.respond(route, answer('x'))).code).toBe('forbidden');
    const unknown = { ...page, name: 'respond.missing.v1' };
    expect(thrown(() => kernel.respond(unknown, answer('x'))).code).toBe('unknown_topic');
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- not requestable on purpose
    const notReq = told as unknown as typeof page;
    const e = thrown(() => kernel.respond(notReq, answer('x')));
    expect(e.code).toBe('not_requestable');
    expect(e.message).toBe('respond.told.v1 has no reply schema');
  });

  it('a second respond on a topic throws invalid; off() frees the topic at once', async () => {
    const kernel = setup();
    const off = kernel.respond(page, answer('first'));
    const e = thrown(() => kernel.respond(page, answer('second')));
    expect(e.code).toBe('invalid');
    expect(e.message).toBe('respond.page.v1 already has a host responder');
    // The first still answers.
    expect(await kernel.request(page, { n: 1 })).toEqual({ n: 1, by: 'first' });
    off();
    const off2 = kernel.respond(page, answer('second'));
    expect(await kernel.request(page, { n: 2 })).toEqual({ n: 2, by: 'second' });
    // The first off() again changes nothing.
    off();
    expect(await kernel.request(page, { n: 3 })).toEqual({ n: 3, by: 'second' });
    off2();
  });

  it('refuses a topic exposed to agents with invalid', () => {
    const kernel = setup({ agents: { expose: [tool.name] } });
    const e = thrown(() => kernel.respond(tool, answer('host')));
    expect(e.code).toBe('invalid');
    expect(e.message).toBe('respond.tool.v1 is exposed to agents; answer it from an isolate');
    // Nothing was registered: the host has no responder for it.
    return expect(rejection(kernel.request(tool, { n: 1 }))).resolves.toMatchObject({
      code: 'no_responder',
    });
  });

  it('a handler that throws or rejects is logged and sends nothing: the caller times out', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const kernel = setup();
    kernel.respond(page, (v) => {
      if (v.n === 1) throw new Error('thrown');
      return Promise.reject(new Error('rejected'));
    });
    await busUp(kernel);
    const [a, b] = await Promise.all([
      rejection(kernel.request(page, { n: 1 }, { timeoutMs: 300 })),
      rejection(kernel.request(page, { n: 2 }, { timeoutMs: 300 })),
    ]);
    expect([a.code, b.code]).toEqual(['timeout', 'timeout']);
    const logged = error.mock.calls.map((c) => String(c[1]));
    expect(logged).toEqual(expect.arrayContaining(['Error: thrown', 'Error: rejected']));
  });

  it('a reply that fails the reply schema answers the caller with reply_invalid, and the refusal is logged', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const kernel = setup();
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- an invalid reply on purpose
    kernel.respond(page, () => ({ nope: true }) as unknown as Answer);
    expect((await rejection(kernel.request(page, { n: 1 }))).code).toBe('reply_invalid');
    await vi.waitUntil(() => error.mock.calls.length > 0);
    expect(String(error.mock.calls[0]?.[0])).toMatch(
      /the bus refused a reply on respond\.page\.v1/,
    );
  });

  it('runs handlers at once: a slow request holds up none behind it', async () => {
    const kernel = setup();
    const slow = gate();
    kernel.respond(page, async (v) => {
      if (v.n === 1) await slow.promise;
      return { n: v.n, by: 'host' };
    });
    const done: number[] = [];
    const first = kernel.request(page, { n: 1 }).then(() => done.push(1));
    await kernel.request(page, { n: 2 }).then(() => done.push(2));
    slow.open();
    await first;
    expect(done).toEqual([2, 1]);
  });

  it('with an isolate responder too, every handler runs and the first reply settles the request', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const kernel = setup();
    const ran: number[] = [];
    kernel.respond(page, async (v) => {
      ran.push(v.n);
      await sleep(150);
      return { n: v.n, by: 'host' };
    });
    kernel.spawn({
      id: 'R',
      src,
      grants: { publish: [], subscribe: [page.name] },
      config: { mode: 'responder' },
    });
    await busUp(kernel);
    // The isolate subscribes once it has started: ask until it answers first.
    let n = 0;
    let got: Answer | undefined;
    await vi.waitUntil(
      async () => {
        got = await kernel.request(page, { n: ++n });
        return got.by === 'R';
      },
      { timeout: 5000 },
    );
    expect(got).toEqual({ n, by: 'R' });
    await vi.waitUntil(() => ran.includes(n));
    // The host's late reply gets already_replied, which isn't an error to log.
    await sleep(300);
    expect(error).not.toHaveBeenCalled();
  });
});

describe('kernel.respond: off()', () => {
  it('stops new requests, lets running handlers reply, and aborts nothing', async () => {
    const kernel = setup();
    const slow = gate();
    const calls: number[] = [];
    const signals: AbortSignal[] = [];
    const off = kernel.respond(page, async (v, { signal }) => {
      calls.push(v.n);
      signals.push(signal);
      await slow.promise;
      return { n: v.n, by: 'old' };
    });
    await busUp(kernel);
    const owed = kernel.request(page, { n: 1 }, { timeoutMs: 5000 });
    await vi.waitUntil(() => calls.length === 1);
    off();
    expect((await rejection(kernel.request(page, { n: 2 }))).code).toBe('no_responder');
    kernel.respond(page, answer('new'));
    expect(await kernel.request(page, { n: 3 })).toEqual({ n: 3, by: 'new' });
    expect(calls).toEqual([1]);
    expect(signals[0]?.aborted).toBe(false);
    slow.open();
    expect(await owed).toEqual({ n: 1, by: 'old' });
  });

  it('the reply of the last handler running at off() reaches its caller', async () => {
    const kernel = setup();
    await busUp(kernel);
    let timeouts = 0;
    for (let i = 0; i < 10; i++) {
      const slow = gate();
      let started = false;
      const off = kernel.respond(page, async (v) => {
        started = true;
        await slow.promise;
        return { n: v.n, by: 'old' };
      });
      const call = kernel.request(page, { n: i }, { timeoutMs: 500 });
      // oxlint-disable-next-line no-await-in-loop -- one responder at a time, each stopped mid-request
      await vi.waitUntil(() => started);
      off();
      slow.open();
      // oxlint-disable-next-line no-await-in-loop -- one responder at a time, each stopped mid-request
      const got = await call.then(
        (v) => v,
        (e: unknown) => e,
      );
      if (codeOf(got) === 'timeout') timeouts++;
      else expect(got).toEqual({ n: i, by: 'old' });
    }
    expect(timeouts).toBe(0);
  });

  it('a refused reply from the last handler running at off() is logged', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const kernel = setup();
    const slow = gate();
    let started = false;
    const off = kernel.respond(page, async () => {
      started = true;
      await slow.promise;
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- an invalid reply on purpose
      return { nope: true } as unknown as Answer;
    });
    await busUp(kernel);
    const call = rejection(kernel.request(page, { n: 1 }, { timeoutMs: 2000 }));
    await vi.waitUntil(() => started);
    off();
    await sleep(50);
    slow.open();
    expect((await call).code).toBe('reply_invalid');
    await vi.waitUntil(() => error.mock.calls.length > 0);
    expect(String(error.mock.calls[0]?.[0])).toMatch(
      /the bus refused a reply on respond\.page\.v1/,
    );
  });

  it('off() from a handler stops the requests delivered with it', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const kernel = setup();
    const seen: number[] = [];
    const off = kernel.respond(page, (v) => {
      seen.push(v.n);
      if (v.n === 1) {
        off();
        throw new Error('fatal');
      }
      return answer('host')(v);
    });
    expect(await kernel.request(page, { n: 0 })).toEqual({ n: 0, by: 'host' });
    const calls = [1, 2, 3, 4, 5].map((n) =>
      rejection(kernel.request(page, { n }, { timeoutMs: 400 })),
    );
    const codes = (await Promise.all(calls)).map((e) => e.code);
    expect(seen).toEqual([0, 1]);
    // Request 1's handler threw; the others came after off().
    expect(codes[0]).toBe('timeout');
  });

  it("doesn't abort the signal when the caller times out", async () => {
    const kernel = setup();
    let signal: AbortSignal | undefined;
    kernel.respond(page, (_v, req) => {
      signal = req.signal;
      return new Promise<Answer>(() => {});
    });
    await busUp(kernel);
    const call = rejection(kernel.request(page, { n: 1 }, { timeoutMs: 1000 }));
    await vi.waitUntil(() => signal !== undefined);
    expect((await call).code).toBe('timeout');
    expect(signal?.aborted).toBe(false);
  });

  it('kernel.destroy() aborts the signal of every running handler', async () => {
    const kernel = createKernel({
      contracts: { url: contractsUrl, list },
      workers: { isolateBootstrap: bootstrap, bus: busWorker },
    });
    let signal: AbortSignal | undefined;
    kernel.respond(page, (_v, req) => {
      signal = req.signal;
      return new Promise<Answer>(() => {});
    });
    await busUp(kernel);
    void kernel.request(page, { n: 1 }, { timeoutMs: 5000 }).catch(() => {});
    await vi.waitUntil(() => signal !== undefined);
    await kernel.destroy();
    expect(signal?.aborted).toBe(true);
  });
});

describe('kernel.respond: a handler that never settles', () => {
  it('holds the commit: the next 999 requests are answered, then nothing until it settles', async () => {
    const kernel = setup();
    const hung = gate();
    const calls = new Set<number>();
    kernel.respond(page, async (v) => {
      calls.add(v.n);
      if (v.n === 0) await hung.promise;
      return { n: v.n, by: 'host' };
    });
    await busUp(kernel);
    const first = kernel.request(page, { n: 0 }, { timeoutMs: 20_000 });
    await vi.waitUntil(() => calls.has(0));
    const answered = await Promise.all(
      Array.from({ length: 999 }, (_, i) =>
        kernel.request(page, { n: i + 1 }, { timeoutMs: 10_000 }),
      ),
    );
    expect(answered).toHaveLength(999);
    // The subscription's credit is 1,000 records: the next one waits for the commit.
    let late = false;
    const waiting = kernel.request(page, { n: 1000 }, { timeoutMs: 10_000 }).then((r) => {
      late = true;
      return r;
    });
    await sleep(300);
    expect(late).toBe(false);
    expect(calls.has(1000)).toBe(false);
    hung.open();
    expect(await waiting).toEqual({ n: 1000, by: 'host' });
    expect(await first).toEqual({ n: 0, by: 'host' });
  }, 30_000);

  it("a reply that can't be cloned is logged, sends nothing, and holds no commit", async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const unhandled: unknown[] = [];
    const onUnhandled = (e: PromiseRejectionEvent): void => {
      unhandled.push(e.reason);
      e.preventDefault();
    };
    window.addEventListener('unhandledrejection', onUnhandled);
    try {
      const kernel = setup();
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a reply structured clone can't copy, on purpose
      const uncloneable = (() => {}) as unknown as Answer;
      kernel.respond(page, (v) => (v.n === 0 ? uncloneable : answer('host')(v)));
      await busUp(kernel);
      expect((await rejection(kernel.request(page, { n: 0 }, { timeoutMs: 200 }))).code).toBe(
        'timeout',
      );
      const answered = await Promise.all(
        Array.from({ length: 999 }, (_, i) =>
          kernel.request(page, { n: i + 1 }, { timeoutMs: 10_000 }),
        ),
      );
      expect(answered).toHaveLength(999);
      // Past the subscription's 1,000-record credit: answered only if request 0 was committed.
      expect(await kernel.request(page, { n: 1000 }, { timeoutMs: 2000 })).toEqual({
        n: 1000,
        by: 'host',
      });
      expect(unhandled).toEqual([]);
      expect(error.mock.calls.map((c) => String(c[0]))).toEqual([
        '[isoloop] kernel.respond could not send the reply on respond.page.v1',
      ]);
    } finally {
      window.removeEventListener('unhandledrejection', onUnhandled);
    }
  }, 30_000);
});

/** A handler whose first run waits for its signal; later runs answer at once. */
function twice() {
  const runs: { id: string; from: string; signal: AbortSignal }[] = [];
  const handler = async (v: Page, req: { id: string; from: string; signal: AbortSignal }) => {
    runs.push(req);
    if (runs.length === 1) {
      await new Promise((r) => req.signal.addEventListener('abort', r));
      return { n: v.n, by: 'first run' };
    }
    return { n: v.n, by: 'second run' };
  };
  return { runs, handler };
}

describe('kernel.respond: bus restarts', () => {
  it('a host caller gets its answer from the run on the new bus; the first run is aborted and its reply dropped', async () => {
    const kernel = setup();
    const { runs, handler } = twice();
    kernel.respond(page, handler);
    await busUp(kernel);
    const call = kernel.request(page, { n: 7 }, { timeoutMs: 8000 });
    await vi.waitUntil(() => runs.length === 1);
    kernel.debug.crashBus();
    expect(await call).toEqual({ n: 7, by: 'second run' });
    expect(runs[0]?.signal.aborted).toBe(true);
    expect(runs[1]?.id).toBe(runs[0]?.id);
    expect(runs[1]?.signal.aborted).toBe(false);
  });

  it('a request made while the bus restarts counts the host responder and is answered', async () => {
    const kernel = setup();
    kernel.respond(page, answer('host'));
    expect(await kernel.request(page, { n: 1 })).toEqual({ n: 1, by: 'host' });
    kernel.debug.crashBus();
    expect(await kernel.request(page, { n: 2 }, { timeoutMs: 8000 })).toEqual({
      n: 2,
      by: 'host',
    });
  });

  it.each(['before', 'after'])(
    'an isolate caller gets its answer across a bus crash (responder registered %s the isolate)',
    async (when) => {
      const kernel = setup();
      const got = outcomes(kernel);
      const { runs, handler } = twice();
      if (when === 'before') kernel.respond(page, handler);
      kernel.spawn({
        id: 'C',
        src,
        grants: { publish: [out.name, page.name], subscribe: [go.name] },
        config: { mode: 'caller' },
      });
      if (when === 'after') kernel.respond(page, handler);
      await busUp(kernel);
      // The isolate says when its subscription to `go` is in place.
      await vi.waitUntil(() => got.some((o) => o.n === -1), { timeout: 5000 });
      await kernel.publish(go, 5);
      await vi.waitUntil(() => runs.length === 1);
      expect(runs[0]?.from).toBe('C');
      kernel.debug.crashBus();
      await vi.waitUntil(() => got.some((o) => o.n === 5), { timeout: 8000 });
      expect(got.find((o) => o.n === 5)).toEqual({
        n: 5,
        ok: true,
        reply: { n: 5, by: 'second run' },
      });
      expect(runs[0]?.signal.aborted).toBe(true);
    },
  );

  it('on a persistent topic, a host caller gets its answer across a bus crash', async () => {
    const kernel = setup({ bus: { commitIntervalMs: 0 } });
    const { runs, handler } = twice();
    // One settled request first, so the connection's first commit reaches the old bus.
    let warm = true;
    kernel.respond(saved, (v, req) => {
      if (warm) return { n: v.n, by: 'warm' };
      return handler(v, req);
    });
    expect(await kernel.request(saved, { n: 1 })).toEqual({ n: 1, by: 'warm' });
    await sleep(100);
    warm = false;
    const call = kernel.request(saved, { n: 2 }, { timeoutMs: 8000 });
    await vi.waitUntil(() => runs.length === 1);
    kernel.debug.crashBus();
    expect(await call).toEqual({ n: 2, by: 'second run' });
    expect(runs[0]?.signal.aborted).toBe(true);
  });

  it('on a persistent topic, an isolate caller gets its answer across a bus crash', async () => {
    const kernel = setup({ bus: { commitIntervalMs: 0 } });
    const got = outcomes(kernel);
    const { runs, handler } = twice();
    let warm = true;
    kernel.respond(saved, (v, req) => {
      if (warm) return { n: v.n, by: 'warm' };
      return handler(v, req);
    });
    kernel.spawn({
      id: 'C',
      src,
      grants: { publish: [out.name, saved.name], subscribe: [go.name] },
      config: { mode: 'caller', topic: 'saved' },
    });
    await busUp(kernel);
    await vi.waitUntil(() => got.some((o) => o.n === -1), { timeout: 5000 });
    // One settled request first, so the connection's first commit reaches the old bus.
    await kernel.publish(go, 1);
    await vi.waitUntil(() => got.some((o) => o.n === 1));
    await sleep(100);
    warm = false;
    await kernel.publish(go, 2);
    await vi.waitUntil(() => runs.length === 1);
    kernel.debug.crashBus();
    await vi.waitUntil(() => got.some((o) => o.n === 2), { timeout: 8000 });
    expect(got.find((o) => o.n === 2)).toEqual({
      n: 2,
      ok: true,
      reply: { n: 2, by: 'second run' },
    });
  });
});

/** Requests n=1..10 at once, which adaptive delivery batches. */
const burst = (kernel: Kernel): void => {
  for (let n = 1; n <= 10; n++)
    void kernel.request(page, { n }, { timeoutMs: 1000 }).catch(() => {});
};

/** Publishes 0 and waits for it, then 1..10 at once, which adaptive delivery batches. */
const publishBurst = async (kernel: Kernel, seen: number[]): Promise<void> => {
  await kernel.publish(told, 0);
  await vi.waitUntil(() => seen.includes(0));
  await Promise.all(
    Array.from({ length: 10 }, (_, i) => kernel.publish(told, i + 1).catch(() => {})),
  );
};

describe('a stop inside a callback stops the rest of a batched delivery', () => {
  it('kernel.respond: kernel.destroy() from a handler starts none of the requests after it', async () => {
    const kernel = setup();
    const seen: number[] = [];
    kernel.respond(page, (v) => {
      seen.push(v.n);
      if (v.n === 2) void kernel.destroy();
      return answer('host')(v);
    });
    expect(await kernel.request(page, { n: 0 })).toEqual({ n: 0, by: 'host' });
    burst(kernel);
    await vi.waitUntil(() => seen.includes(2));
    await sleep(300);
    expect(seen).toEqual([0, 1, 2]);
  });

  it('kernel.respond: once kernel.destroy() has resolved, the topic has no responder', async () => {
    const kernel = setup();
    kernel.respond(page, answer('host'));
    await kernel.destroy();
    expect(
      codeOf(await kernel.request(page, { n: 1 }, { timeoutMs: 500 }).catch((e: unknown) => e)),
    ).toBe('no_responder');
  });

  it('kernel.subscribe: a bus crash from a callback delivers none of the records after it', async () => {
    const kernel = setup();
    const seen: number[] = [];
    let crashed = false;
    kernel.subscribe(told, (r) => {
      seen.push(r.value);
      if (r.value === 2 && !crashed) {
        crashed = true;
        kernel.debug.crashBus();
      }
    });
    await publishBurst(kernel, seen);
    await vi.waitUntil(() => crashed);
    await sleep(300);
    // A memory topic's log goes with the bus: nothing after 2 comes back.
    expect(seen).toEqual([0, 1, 2]);
  });

  it('kernel.subscribe: kernel.destroy() from a callback delivers none of the records after it', async () => {
    const kernel = setup();
    const seen: number[] = [];
    kernel.subscribe(told, (r) => {
      seen.push(r.value);
      if (r.value === 2) void kernel.destroy();
    });
    // Not awaited: a publish still waiting for its answer at `destroy()` never settles (#810).
    void publishBurst(kernel, seen);
    await vi.waitUntil(() => seen.includes(2), { timeout: 5000 });
    await sleep(300);
    expect(seen).toEqual([0, 1, 2]);
  });
});
