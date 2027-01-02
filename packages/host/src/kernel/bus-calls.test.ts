// The checks and answers of the kernel's own bus calls, each with its text, on
// a stand-in bus worker that says what the test tells it to.
import { routeTopic } from '@isoloop/protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';
import list, { page, told, tool } from '../__fixtures__/respond-contracts';
import { standInWorkers, type StandInWorker } from '../../test/sleep-workers';
import { BusError, createKernel, type Kernel, type KernelConfig } from '../index';

const NO_BUS = 'No bus worker: KernelConfig.contracts is not set';
const isolateBootstrap = 'unused.js';
const kernels: Kernel[] = [];
afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(kernels.splice(0).map((k) => k.destroy()));
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const make = (config: Partial<KernelConfig>): Kernel => {
  const kernel = createKernel({ workers: { isolateBootstrap }, routing: false, ...config });
  kernels.push(kernel);
  return kernel;
};

/** A kernel without contracts. */
const bare = (): Kernel => {
  standInWorkers();
  return make({});
};

function withBus(config: Partial<KernelConfig> = {}) {
  const workers = standInWorkers();
  const kernel = make({
    contracts: { url: 'about:blank', list },
    workers: { isolateBootstrap, bus: 'bus.js' },
    ...config,
  });
  const bus = workers.last('isoloop-bus');
  bus.say('ready', { engine: 'x', storage: 'memory', restored: [] });
  /** What the bus was sent of one type, with the message's id. */
  const sent = (t: string) => bus.got.filter((m) => m.t === t);
  return { kernel, workers, bus, sent };
}

/** The bus answers the last `t` it was sent. */
const answer = (bus: StandInWorker, t: string, p: unknown): void => {
  const asked = bus.got.filter((m) => m.t === t);
  const re: unknown = Reflect.get(asked[asked.length - 1] ?? {}, 'id');
  bus.dispatchEvent(new MessageEvent('message', { data: { v: 1, t: 'result', re, p } }));
};

const asData = (how: string, e: unknown) => {
  if (e instanceof BusError) return { how, code: e.code, message: e.message };
  return { how, message: e instanceof Error && e.name === 'Error' ? e.message : String(e) };
};
/** What a call failed with, as plain data: a rejection, or an error thrown at once. */
async function failure(fn: () => unknown) {
  let p: unknown;
  try {
    p = fn();
  } catch (e) {
    return asData('threw', e);
  }
  return Promise.resolve(p).then(
    () => 'passed',
    (e: unknown) => asData('rejected', e),
  );
}

// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the kernel's own topic, which has no reply
const system = routeTopic as unknown as typeof page;
const missing = { ...page, name: 'respond.missing.v1' };
// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- not requestable on purpose
const notRequestable = told as unknown as typeof page;
const forbidden = { code: 'forbidden', message: 'isoloop.route.v1 belongs to the kernel' };
const noBus = { code: 'bus_unavailable', message: NO_BUS };
const reply = () => ({ n: 0, by: 'host' });

describe('without contracts', () => {
  it('publish, request and dropTopic reject, respond and tap throw, each with the same words', async () => {
    const k = bare();
    expect(await failure(() => k.publish(told, 1))).toEqual({ how: 'rejected', ...noBus });
    expect(await failure(() => k.request(page, { n: 1 }))).toEqual({ how: 'rejected', ...noBus });
    expect(await failure(() => k.dropTopic('x'))).toEqual({ how: 'rejected', ...noBus });
    expect(await failure(() => k.respond(page, reply))).toEqual({ how: 'threw', ...noBus });
    const inspector = k.inspect();
    expect(await failure(() => inspector.tap({ topics: ['*'] }, () => {}))).toEqual({
      how: 'threw',
      ...noBus,
    });
    expect(await failure(() => inspector.records('x', { last: 1 }))).toEqual({
      how: 'rejected',
      ...noBus,
    });
  });

  it('subscribe and watch throw a plain Error, not a BusError', async () => {
    const k = bare();
    const plain = { how: 'threw', message: NO_BUS };
    expect(await failure(() => k.subscribe(told, () => {}))).toEqual(plain);
    expect(await failure(() => k.watch(told, () => {}))).toEqual(plain);
  });

  it("the kernel's own topics are refused first, and request's options before them", async () => {
    const k = bare();
    expect(await failure(() => k.publish(system, { n: 1 }))).toEqual({
      how: 'rejected',
      ...forbidden,
    });
    expect(await failure(() => k.request(system, { n: 1 }))).toEqual({
      how: 'rejected',
      ...forbidden,
    });
    expect(await failure(() => k.respond(system, reply))).toEqual({ how: 'threw', ...forbidden });
    expect(await failure(() => k.request(system, { n: 1 }, { timeoutMs: 0 }))).toEqual({
      how: 'rejected',
      code: 'invalid',
      message: 'timeoutMs must be a positive number of milliseconds',
    });
  });
});

describe('a topic that can’t be requested', () => {
  it('is refused by request and respond with the same words', async () => {
    const { kernel: k, sent } = withBus();
    const unknown = { code: 'unknown_topic', message: 'unknown topic respond.missing.v1' };
    const plain = { code: 'not_requestable', message: 'respond.told.v1 has no reply schema' };
    expect(await failure(() => k.request(missing, { n: 1 }))).toEqual({
      how: 'rejected',
      ...unknown,
    });
    expect(await failure(() => k.respond(missing, reply))).toEqual({ how: 'threw', ...unknown });
    expect(await failure(() => k.request(notRequestable, { n: 1 }))).toEqual({
      how: 'rejected',
      ...plain,
    });
    expect(await failure(() => k.respond(notRequestable, reply))).toEqual({
      how: 'threw',
      ...plain,
    });
    // Neither reached the bus.
    expect([...sent('request'), ...sent('attach')]).toEqual([]);
  });

  it('is refused before an aborted signal counts', async () => {
    const { kernel: k } = withBus();
    const signal = AbortSignal.abort();
    expect(await failure(() => k.request(missing, { n: 1 }, { signal }))).toMatchObject({
      code: 'unknown_topic',
    });
    expect(await failure(() => k.request(notRequestable, { n: 1 }, { signal }))).toMatchObject({
      code: 'not_requestable',
    });
  });
});

describe('request', () => {
  const aborted = {
    how: 'rejected',
    code: 'aborted',
    message: 'The request on respond.page.v1 was aborted',
  };
  const noResponder = {
    how: 'rejected',
    code: 'no_responder',
    message:
      'Nothing can answer respond.page.v1: no host responder, and no isolate with a subscribe grant for it is running or restarting',
  };
  /** An isolate that may answer `page`. */
  const answerer = { id: 'A', src: 'unused.js', grants: { publish: [], subscribe: [page.name] } };

  it('an aborted signal counts before the lack of a responder, and nothing is sent', async () => {
    const { kernel: k, sent } = withBus();
    const signal = AbortSignal.abort();
    expect(await failure(() => k.request(page, { n: 1 }, { signal }))).toEqual(aborted);
    expect(await failure(() => k.request(page, { n: 1 }))).toEqual(noResponder);
    expect(sent('request')).toEqual([]);
  });

  it('an isolate without grants answers nothing; one that is starting counts', async () => {
    const { kernel: k, sent } = withBus();
    k.spawn({ id: 'none', src: 'unused.js' });
    expect(await failure(() => k.request(page, { n: 1 }))).toEqual(noResponder);
    k.spawn(answerer);
    void k.request(page, { n: 1 }).catch(() => {});
    expect(sent('request')).toHaveLength(1);
  });

  it('waits 30 s by default, says how long it waited, and drops what comes later', async () => {
    const { kernel: k, bus, sent } = withBus();
    k.spawn(answerer);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let got: unknown;
    void failure(() => k.request(page, { n: 1 })).then((r) => (got = r));
    expect(sent('request')[0]?.p).toMatchObject({ timeoutMs: 30_000 });
    await vi.advanceTimersByTimeAsync(29_999);
    expect(got).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(got).toEqual({
      how: 'rejected',
      code: 'timeout',
      message: 'No reply on respond.page.v1 within 30000 ms',
    });
    answer(bus, 'request', { ok: true, value: { n: 1, by: 'late' } });
  });

  it('passes its options on, and only the ones that were given', () => {
    const { kernel: k, sent } = withBus();
    k.spawn(answerer);
    void k.request(page, { n: 1 }).catch(() => {});
    void k.request(page, { n: 2 }, { key: 'k', via: 'mcp', timeoutMs: 5 }).catch(() => {});
    const [plain, full] = sent('request').map((m) => m.p);
    expect(plain).not.toHaveProperty('via');
    expect(plain).not.toHaveProperty('key');
    expect(full).toMatchObject({ key: 'k', via: 'mcp', timeoutMs: 5, value: { n: 2 } });
  });

  it('aborted while it waits, it rejects and no longer waits for the next bus', async () => {
    const {
      kernel: k,
      workers,
      bus,
    } = withBus({
      supervisor: { backoff: { initialMs: 1, factor: 1, maxMs: 1 } },
    });
    k.spawn(answerer);
    const ac = new AbortController();
    const call = failure(() => k.request(page, { n: 1 }, { signal: ac.signal }));
    ac.abort();
    expect(await call).toEqual(aborted);
    k.debug.crashBus();
    await vi.waitUntil(() => workers.last('isoloop-bus') !== bus);
    const next = workers.last('isoloop-bus');
    next.say('ready', { engine: 'x', storage: 'memory', restored: [] });
    expect(next.got.filter((m) => m.t === 'request')).toEqual([]);
  });

  it('once answered, it leaves no timer and no listener on the signal', async () => {
    const { kernel: k, bus } = withBus();
    k.spawn(answerer);
    const { signal } = new AbortController();
    const added = vi.spyOn(signal, 'addEventListener');
    const removed = vi.spyOn(signal, 'removeEventListener');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const before = vi.getTimerCount();
    const call = k.request(page, { n: 1 }, { signal });
    expect(vi.getTimerCount()).toBe(before + 1);
    answer(bus, 'request', { ok: true, value: { n: 1, by: 'A' } });
    expect(await call).toEqual({ n: 1, by: 'A' });
    expect(vi.getTimerCount()).toBe(before);
    expect(added).toHaveBeenCalledTimes(1);
    expect(removed.mock.calls).toEqual([['abort', added.mock.calls[0]?.[1]]]);
  });

  it('rejects with what the bus answers, its issues included', async () => {
    const { kernel: k, bus } = withBus();
    k.spawn(answerer);
    const error = { code: 'invalid', message: 'bad', issues: [{ message: 'n', path: ['n'] }] };
    const call = k.request(page, { n: 1 });
    answer(bus, 'request', { ok: false, error });
    await expect(call).rejects.toMatchObject({ name: 'BusError', ...error });
  });
});

describe('publish and dropTopic', () => {
  it('pass the key and force on, and reject with what the bus answers', async () => {
    const { kernel: k, bus, sent } = withBus();
    const published = k.publish(told, 1, { key: 'k' });
    expect(sent('publish')[0]?.p).toMatchObject({ topic: told.name, key: 'k', value: 1 });
    const error = { code: 'quota_exceeded', message: 'full' };
    answer(bus, 'publish', { ok: false, error });
    await expect(published).rejects.toMatchObject({ name: 'BusError', ...error });
    void k.dropTopic('a').catch(() => {});
    const dropped = k.dropTopic('b', { force: true });
    expect(sent('drop').map((m) => m.p)).toEqual([
      { topic: 'a', force: false },
      { topic: 'b', force: true },
    ]);
    answer(bus, 'drop', { ok: false, error });
    await expect(dropped).rejects.toMatchObject({ name: 'BusError', ...error });
  });
});

describe('respond', () => {
  it('refuses a second responder and a topic exposed to agents, in these words', async () => {
    const { kernel: k } = withBus({ agents: { expose: [tool.name] } });
    k.respond(page, reply);
    expect(await failure(() => k.respond(page, reply))).toEqual({
      how: 'threw',
      code: 'invalid',
      message: 'respond.page.v1 already has a host responder',
    });
    expect(await failure(() => k.respond(tool, reply))).toEqual({
      how: 'threw',
      code: 'invalid',
      message: 'respond.tool.v1 is exposed to agents; answer it from an isolate',
    });
  });

  it('after destroy() the host answers no topic', async () => {
    const { kernel: k } = withBus();
    k.respond(page, reply);
    await k.destroy();
    expect(await failure(() => k.request(page, { n: 1 }))).toMatchObject({ code: 'no_responder' });
  });
});

/** `o`, with the name of each field that's read put on `log`. */
const logged = <T extends object>(o: T, log: PropertyKey[]): T =>
  new Proxy(o, {
    get(target, field) {
      log.push(field);
      const value: unknown = Reflect.get(target, field);
      return value;
    },
  });

describe('reading the topic and the options, which can be getters that run the page’s code', () => {
  it('publish reads the name for its check, and again for the call', async () => {
    const { kernel: k, sent } = withBus();
    const log: PropertyKey[] = [];
    void k.publish(logged(told, log), 1, logged({ key: 'k' }, log)).catch(() => {});
    expect(log).toEqual(['name', 'name', 'key']);
    expect(sent('publish')).toHaveLength(1);
  });

  it('publish reads the name of a refused topic again for its text, and once without a bus', async () => {
    const k = bare();
    const refused: PropertyKey[] = [];
    const opts = { key: 'k' };
    expect(
      await failure(() => k.publish(logged(system, refused), { n: 1 }, logged(opts, refused))),
    ).toMatchObject(forbidden);
    expect(refused).toEqual(['name', 'name']);
    const without: PropertyKey[] = [];
    expect(
      await failure(() => k.publish(logged(told, without), 1, logged(opts, without))),
    ).toMatchObject(noBus);
    expect(without).toEqual(['name']);
  });

  it('request reads the name once, ahead of its options, and the signal after the topic’s checks', async () => {
    const { kernel: k, sent } = withBus();
    k.spawn({ id: 'A', src: 'unused.js', grants: { publish: [], subscribe: [page.name] } });
    const all = {
      timeoutMs: 5,
      key: 'k',
      via: 'mcp' as const,
      signal: new AbortController().signal,
    };
    /** The fields read by a request on `topic`; a field read several times in a row counts once. */
    const reads = (topic: typeof page) => {
      const log: PropertyKey[] = [];
      void k.request(logged(topic, log), { n: 1 }, logged(all, log)).catch(() => {});
      expect(log.filter((field) => field === 'name')).toHaveLength(1);
      return log.filter((field, i) => field !== log[i - 1]);
    };
    const checked = ['name', 'timeoutMs', 'key', 'via'];
    expect(reads(page)).toEqual([...checked, 'signal', 'timeoutMs', 'key', 'via']);
    expect(sent('request')).toHaveLength(1);
    expect(reads(missing)).toEqual(checked);
  });
});

it('the kernel has these methods, in this order', () => {
  expect(Object.keys(bare())).toEqual([
    'spawn',
    'stop',
    'restart',
    'resume',
    'publish',
    'request',
    'tools',
    'respond',
    'dropTopic',
    'subscribe',
    'watch',
    'debug',
    'on',
    'isolates',
    'inspect',
    'pools',
    'syncRoute',
    'destroy',
  ]);
});
