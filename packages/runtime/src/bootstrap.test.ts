import type { HostToIsolate, InitSource, IsolateToHost } from '@isoloop/protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';

type Msg = IsolateToHost;

const workers: Worker[] = [];
afterEach(() => {
  for (const w of workers.splice(0)) w.terminate();
});

const fixture = (name: string): string =>
  new URL(`./__fixtures__/${name}.ts`, import.meta.url).href;

function spawn(
  src: string,
  protocol = { min: 1, max: 1 },
  renderFmt = 'isoloop-dom@1',
  source?: InitSource,
) {
  const worker = new Worker(new URL('./bootstrap.ts', import.meta.url), { type: 'module' });
  workers.push(worker);
  const got: Msg[] = [];
  const errors: string[] = [];
  const t0 = performance.now();
  const at = new Map<string, number>();
  worker.addEventListener('message', (e: MessageEvent<Msg>) => {
    got.push(e.data);
    if (!at.has(e.data.t)) at.set(e.data.t, performance.now() - t0);
  });
  worker.addEventListener('error', (e) => {
    e.preventDefault();
    errors.push(e.message);
  });
  const { port1, port2 } = new MessageChannel();
  const init: HostToIsolate = {
    v: 1,
    t: 'init',
    p: {
      isolateId: 'T',
      protocol,
      renderFmt,
      config: null,
      grants: { publish: ['*'], subscribe: ['*'] },
      busPort: port2,
      heartbeatMs: 100,
      src,
      ...(source ? { source } : {}),
    },
  };
  worker.postMessage(init, [port2]);
  const send = (
    msg: HostToIsolate | { v: 1; t: string; p: unknown },
    transfer: Transferable[] = [],
  ) => {
    worker.postMessage(msg, transfer);
  };
  const click = (target: string) => {
    send({
      v: 1,
      t: 'event',
      p: {
        type: 'click',
        target,
        currentTargets: [target],
        mods: { alt: false, ctrl: false, meta: false, shift: false },
      },
    });
  };
  return { got, errors, at, send, click, bus: port1 };
}

const until = (ok: () => boolean, timeout = 2000): Promise<void> =>
  vi.waitFor(
    () => {
      if (!ok()) throw new Error('not yet');
    },
    { timeout, interval: 10 },
  );

const patches = (got: Msg[]) => got.flatMap((m) => (m.t === 'patch' ? [m.p.batch] : []));

/** The node id of the first node the first patch inserts. */
const firstId = (got: Msg[]): string => {
  const batch = patches(got)[0];
  const insert: unknown = Array.isArray(batch) ? batch[0] : undefined;
  const node: unknown = Array.isArray(insert) ? insert[2] : undefined;
  return String(typeof node === 'object' && node !== null ? Reflect.get(node, 'id') : '');
};

/** The first error the isolate posts. */
const reported = async (got: Msg[]) => {
  await until(() => got.some((m) => m.t === 'error'), 5000);
  const error = got.find((m) => m.t === 'error');
  return { fatal: error?.p.fatal, message: error?.p.message };
};

describe('isolate bootstrap', () => {
  it('posts ready, then patch, then beat within 250 ms of ready', async () => {
    const { got, at } = spawn(fixture('dom-hello'));
    await until(() => at.has('ready') && at.has('patch') && at.has('beat'), 5000);
    const types = got.map((m) => m.t);
    expect(types.indexOf('ready')).toBeLessThan(types.indexOf('patch'));
    // Timed from `ready`, not from spawning: before `ready` the worker fetches
    // and compiles its modules, which on a slow CI runner alone took over 250 ms.
    // After it, the first patch and heartbeat are the runtime's own work.
    const ready = at.get('ready') ?? 0;
    expect((at.get('beat') ?? Infinity) - ready).toBeLessThan(250);
    expect((at.get('patch') ?? Infinity) - ready).toBeLessThan(250);
    expect(got.find((m) => m.t === 'ready')).toEqual({
      v: 1,
      t: 'ready',
      p: { runtime: '@isoloop/runtime', adapter: 'vanilla', renderFmt: 'isoloop-dom@1' },
    });
  });

  it('surfaces a throwing handler as a worker error', async () => {
    const { errors, click, got } = spawn(fixture('dom-crash'));
    await until(() => patches(got).length === 1);
    click(firstId(got));
    await until(() => errors.length > 0);
    expect(errors[0]).toContain('fixture crash');
  });

  it('posts a fatal protocol_mismatch for an unsupported range', async () => {
    const { got } = spawn(fixture('dom-hello'), { min: 2, max: 3 });
    await until(() => got.length > 0);
    expect(got[0]).toMatchObject({ t: 'error', p: { fatal: true, code: 'protocol_mismatch' } });
    expect(got.some((m) => m.t === 'ready')).toBe(false);
  });

  it('posts a fatal error for a default export that is a plain function', async () => {
    const { got } = spawn(fixture('fn-default'));
    await until(() => got.some((m) => m.t === 'error'));
    expect(got.find((m) => m.t === 'error')).toMatchObject({ p: { fatal: true } });
    expect(got.some((m) => m.t === 'ready')).toBe(false);
  });

  it('posts a fatal error for a module without a default export', async () => {
    const { got } = spawn(fixture('no-default'));
    await until(() => got.some((m) => m.t === 'error'));
    expect(got.find((m) => m.t === 'error')).toMatchObject({ p: { fatal: true } });
    expect(got.some((m) => m.t === 'ready')).toBe(false);
  });

  describe.each(['object', 'proxy'])('a thrown value with no text: %s', (what) => {
    const textless = (at: string): string => `${fixture('textless')}?at=${at}&what=${what}`;
    const TEXT = 'a value with no text';

    it.each([
      ['module', `Could not import ${textless('module')}: ${TEXT}`],
      ['export', TEXT],
      ['start', `start() threw: ${TEXT}`],
    ])('at %s: fatal, and named so', async (at, message) => {
      expect(await reported(spawn(textless(at)).got)).toEqual({ fatal: true, message });
    });

    it('passed to ctx.reportError', async () => {
      const { got } = spawn(textless('report'));
      expect(await reported(got)).toEqual({ fatal: false, message: TEXT });
    });

    it('from a subscription’s handler', async () => {
      const { got, bus } = spawn(textless('handler'));
      const records = [{ offset: 0, value: 1, ts: 0, producer: 'X' }];
      bus.addEventListener('message', (e: MessageEvent<{ t: string }>) => {
        if (e.data.t === 'subscribe')
          bus.postMessage({ v: 1, t: 'deliver', p: { topic: 't.v1', records, seq: 1 } });
      });
      bus.start();
      expect(await reported(got)).toEqual({ fatal: false, message: TEXT });
    });

    it.each([
      ['module', `could not import its loader ${textless('module')}: ${TEXT}`],
      ['load', TEXT],
    ])('by a scheme’s loader, at %s', async (at, why) => {
      const source = { scheme: 'x', loader: textless(at), rest: 'y', data: null };
      const { got } = spawn('x:y', undefined, undefined, source);
      expect(await reported(got)).toEqual({
        fatal: true,
        message: `Could not load x:y through the "x" scheme: ${why}`,
      });
    });
  });

  it('starts a { start(ctx) } module on isoloop-dom@1 and delivers events', async () => {
    const { got, click } = spawn(fixture('dom-hello'), undefined, 'isoloop-dom@1');
    await until(() => patches(got).length === 1);
    expect(got.find((m) => m.t === 'ready')).toMatchObject({
      p: { adapter: 'vanilla', renderFmt: 'isoloop-dom@1' },
    });
    const [batch] = patches(got);
    expect(batch).toMatchObject([
      [
        'insert',
        0,
        { k: 'el', tag: 'p', listen: ['click'], children: [{ data: 'hello T' }] },
        null,
      ],
    ]);
    const insert: unknown = Array.isArray(batch) ? batch[0] : undefined;
    const node: unknown = Array.isArray(insert) ? insert[2] : undefined;
    const id: unknown = typeof node === 'object' && node !== null ? Reflect.get(node, 'id') : 0;
    expect(id).toBeTypeOf('number');
    click(String(id));
    await until(() => patches(got).length === 2);
    // textContent replaces the children, as in the DOM: the old text node goes, a new one comes.
    expect(patches(got)[1]).toMatchObject([
      ['remove', expect.any(Number)],
      ['insert', id, { k: 'text', data: 'clicked' }, null],
    ]);
  });

  it('reports the requires stamp of a defineIsolate() module in ready, and none for a plain one', async () => {
    const stamped = spawn(fixture('stamped'));
    await until(() => stamped.got.some((m) => m.t === 'ready'));
    const ready = stamped.got.find((m) => m.t === 'ready');
    expect(ready?.t === 'ready' ? ready.p.requires : undefined).toMatch(/^\d+\.\d+$/);
    const plain = spawn(fixture('dom-hello'));
    await until(() => plain.got.some((m) => m.t === 'ready'));
    expect(plain.got.find((m) => m.t === 'ready')?.p).not.toHaveProperty('requires');
  });

  it('reports a stamp below the floor in ready, and never calls that isolate’s start', async () => {
    const { got } = spawn(fixture('stamped-0-1'));
    await until(() => got.some((m) => m.t === 'ready'));
    expect(got.find((m) => m.t === 'ready')).toMatchObject({ p: { requires: '0.1' } });
    // Its start throws: a beat later, still no error.
    await until(() => got.filter((m) => m.t === 'beat').length > 1);
    expect(got.some((m) => m.t === 'error')).toBe(false);
  });

  it('installs the DOM subset before it imports the isolate module', async () => {
    const { got } = spawn(fixture('dom-at-load'));
    await until(() => patches(got).length === 1);
    expect(JSON.stringify(patches(got)[0])).toContain('document at load');
  });

  it('a headless { start(ctx) } module gets no root and no DOM', async () => {
    const { got } = spawn(fixture('dom-headless'), undefined, 'none');
    await until(() => got.some((m) => m.t === 'ready'));
    expect(got.find((m) => m.t === 'ready')).toMatchObject({ p: { renderFmt: 'none' } });
    await new Promise((r) => setTimeout(r, 100));
    expect(got.some((m) => m.t === 'error')).toBe(false);
  });

  it('runs onShutdown handlers before bye', async () => {
    const { got, send } = spawn(fixture('dom-shutdown'), undefined, 'isoloop-dom@1');
    await until(() => JSON.stringify(patches(got)).includes('up'));
    send({ v: 1, t: 'shutdown', p: { reason: 'stop', graceMs: 1000 } });
    await until(() => got.some((m) => m.t === 'bye'));
    const types = got.map((m) => m.t);
    expect(JSON.stringify(patches(got).at(-1))).toContain('bye: stop');
    expect(types.lastIndexOf('patch')).toBeLessThan(types.indexOf('bye'));
  });

  it('keeps a hub port as the worker’s: it reaches no member, and they keep running (ADR 0023, point 35)', async () => {
    const { got, errors, send } = spawn(fixture('dom-shutdown'), undefined, 'isoloop-dom@1');
    await until(() => JSON.stringify(patches(got)).includes('up'));
    const { port1 } = new MessageChannel();
    const hub: HostToIsolate = { v: 1, t: 'hub', p: { pool: 'p', port: port1 } };
    const before = got.length;
    send(hub, [port1]);
    send({ v: 1, t: 'shutdown', p: { reason: 'stop', graceMs: 1000 } });
    await until(() => got.some((m) => m.t === 'bye'));
    expect(errors).toEqual([]);
    expect(got.slice(before).some((m) => m.t === 'error')).toBe(false);
  });
});

// ADR 0020, decision 4: `block { ms }`.
const beats = (got: Msg[]) => got.flatMap((m) => (m.t === 'beat' ? [m.p] : []));

describe('inspection: block', () => {
  it('block makes the worker busy for ms, so the next beat is late by about that', async () => {
    const { got, send, at } = spawn(fixture('dom-hello'));
    await until(() => at.has('ready') && beats(got).length >= 2, 5000);
    const before = beats(got).length;
    send({ v: 1, t: 'block', p: { ms: 600 } });
    await until(() => beats(got).length > before, 5000);
    const late = beats(got).slice(before);
    expect(Math.max(...late.map((b) => b.lagMs))).toBeGreaterThanOrEqual(400);
  });

  it('cuts a longer block to 10 s', { timeout: 30_000 }, async () => {
    const { got, send, at } = spawn(fixture('dom-hello'));
    await until(() => at.has('ready') && beats(got).length >= 1, 5000);
    const before = beats(got).length;
    const t0 = performance.now();
    send({ v: 1, t: 'block', p: { ms: 60_000 } });
    await until(() => beats(got).length > before, 25_000);
    const waited = performance.now() - t0;
    expect(waited).toBeGreaterThanOrEqual(9_500);
    expect(waited).toBeLessThan(15_000);
  });
});
