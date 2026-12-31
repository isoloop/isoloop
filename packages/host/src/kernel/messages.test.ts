// What the kernel does with an isolate's messages and host calls, with stand-in
// workers that say what no real isolate would, or say it late.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { holdClock, standInWorkers, type StandInWorker } from '../__fixtures__/sleep-workers';
import {
  createKernel,
  type IsolateManifest,
  type Kernel,
  type KernelConfig,
  type NavigateRequest,
} from '../index';

const FMT = 'isoloop-dom@1';
const kernels: Kernel[] = [];
let frames: (() => void)[] = [];
/** Runs the compositor's next frame. */
const frame = (): void => {
  for (const fn of frames.splice(0)) fn();
};

beforeEach(() => {
  frames = [];
  vi.stubGlobal('requestAnimationFrame', (fn: () => void) => frames.push(fn));
});
afterEach(async () => {
  await Promise.all(kernels.splice(0).map((k) => k.destroy()));
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
  document.body.style.padding = '';
});

function setup(config: Partial<KernelConfig> = {}) {
  const workers = standInWorkers();
  const kernel = createKernel({ workers: { isolateBootstrap: 'unused.js' }, ...config });
  kernels.push(kernel);
  const headless = (id: string, o: Partial<IsolateManifest> = {}): StandInWorker => {
    kernel.spawn({ id, src: 'unused.js', ...o });
    return workers.last(o.pool === undefined ? id : `pool:${o.pool}`);
  };
  const visual = (id: string, o: Partial<IsolateManifest> = {}): StandInWorker => {
    const surface = document.createElement('div');
    document.body.append(surface);
    return headless(id, { surface, ...o });
  };
  const of = (id: string) => kernel.isolates().find((s) => s.id === id);
  return { kernel, workers, headless, visual, of };
}

/** Sends the kernel any message at all, well-formed or not. */
const send = (w: StandInWorker, data: unknown): void => {
  w.dispatchEvent(new MessageEvent('message', { data }));
};
/** Makes a host call, and says what came back for it. */
const call = (w: StandInWorker, method: string, ...args: unknown[]) => {
  const from = w.got.length;
  send(w, { v: 1, t: 'call', id: 'c1', p: { method, args } });
  return () => w.got.slice(from);
};
const answer = (p: unknown, more: object = {}) => [{ v: 1, t: 'result', re: 'c1', p, ...more }];
const refusal = (code: string, message: string) => answer({ ok: false, error: { code, message } });

const el = (id: number, tag: string) => ({
  k: 'el',
  id,
  tag,
  ns: 'html',
  attrs: [],
  props: [],
  listen: [],
  children: [],
});
const patch = (...nodes: ReturnType<typeof el>[]) => ({
  fmt: FMT,
  batch: nodes.map((n) => ['insert', 0, n, null]),
});
const absolute = (path: string) => new URL(path, document.URL).href;
const shadow = (id: string) =>
  document.querySelector(`iso-surface[data-isolate-id="${id}"]`)?.shadowRoot;

describe('a worker whose isolate was stopped, and its id spawned again', () => {
  it('says nothing more to the page, and its `bye` ends it alone', () => {
    const { kernel, visual, of, workers } = setup();
    const old = visual('A', { grants: { publish: [], subscribe: [], navigate: true } });
    old.ready();
    // Its `bye` comes a microtask later, after all of this.
    void kernel.stop('A');
    const surface = document.createElement('div');
    document.body.append(surface);
    kernel.spawn({ id: 'A', src: 'unused.js', surface });
    // The new one waits for the old worker to go.
    expect(workers.last('A')).toBe(old);

    const events: unknown[] = [];
    for (const e of ['isolate:state', 'isolate:error', 'isolate:crash', 'isolate:beat'] as const)
      kernel.on(e, (d) => events.push([e, d]));
    const before = of('A');
    const from = old.got.length;
    old.ready();
    old.say('patch', patch(el(1, 'p')));
    old.beat();
    old.say('error', { fatal: false, message: 'late' });
    old.say('error', { fatal: true, message: 'late' });
    call(old, 'navigate', '/late');
    call(old, 'measure', '1');
    send(old, { v: 1, t: 'nope', p: {} });
    frame();
    expect(events).toEqual([]);
    expect(of('A')).toEqual(before);
    expect(old.got.slice(from)).toEqual([]);
    expect(shadow('A')?.querySelector('p')).toBeNull();
    expect(old.ended).toBe(false);

    old.say('bye');
    expect(old.ended).toBe(true);
  });
});

describe('`bye`', () => {
  it('from a worker nobody asked to shut down changes nothing', () => {
    const { headless, of } = setup();
    const w = headless('A');
    w.ready();
    w.say('bye');
    expect(w.ended).toBe(false);
    expect(of('A')).toMatchObject({ state: 'running', dropped: 0 });
  });
});

describe('an isolate that is stopping', () => {
  it('still gets its host calls answered, except those that need its surface', async () => {
    const asked: string[] = [];
    const { kernel, visual, headless } = setup({
      onNavigate: ({ from }) => {
        asked.push(from);
        return true;
      },
    });
    const grants = { publish: [], subscribe: [], navigate: true };
    const ws = [visual('V', { grants }), headless('H', { grants })] as const;
    for (const w of ws) {
      w.ready();
      // They take their time to shut down.
      vi.spyOn(w, 'say').mockImplementation(() => {});
    }
    void kernel.stop('V');
    void kernel.stop('H');
    const [v, h] = ws;
    const [toV, toH] = [call(v, 'navigate', '/v'), call(h, 'navigate', '/h')];
    await vi.waitFor(() => {
      expect(toV()).toEqual(answer({ ok: true, value: true }));
      expect(toH()).toEqual(answer({ ok: true, value: true }));
    });
    expect(asked).toEqual(['V', 'H']);
    expect(call(h, 'measure', '1')()).toEqual(
      refusal('no_surface', 'measure: a headless isolate has no surface (ADR 0008)'),
    );
    const measured = call(v, 'measure', '1');
    frame();
    expect(measured()).toEqual([]);
    for (const w of ws) send(w, { v: 1, t: 'bye', p: {} });
    expect(ws.map((w) => w.ended)).toEqual([true, true]);
  });
});

describe('messages it drops are counted', () => {
  it('unknown ones, calls without an id, and patches in another format or before `ready`', () => {
    const { visual, headless, of } = setup();
    const w = visual('V');
    w.say('patch', patch(el(1, 'p')));
    expect(of('V')?.dropped).toBe(1);
    w.ready();
    w.say('patch', { fmt: 'other@1', batch: [] });
    w.say('patch', { fmt: 'none', batch: [] });
    w.say('call', { method: 'measure', args: ['1'] });
    for (const m of [null, 'x', { v: 2, t: 'beat', p: {} }, { v: 1, t: 'nope', p: {} }]) send(w, m);
    expect(of('V')?.dropped).toBe(8);
    const h = headless('H');
    h.ready();
    h.say('patch', { fmt: 'none', batch: [] });
    h.say('patch', patch(el(1, 'p')));
    expect(of('H')?.dropped).toBe(2);
    w.say('patch', patch(el(1, 'p')));
    frame();
    expect(shadow('V')?.querySelector('p')).not.toBeNull();
    expect(of('V')?.dropped).toBe(8);
  });
});

describe('a new worker for the same isolate', () => {
  it('starts without what the last one reported, and keeps the count of dropped messages', async () => {
    const { kernel, visual, workers, of } = setup();
    const first = visual('A');
    first.ready();
    send(first, null);
    const holds = [{ ageMs: 1 }];
    first.say('beat', { lagMs: 0, idle: { sinceDeliveryMs: 0, inFlight: 0, holds, busyMs: 3 } });
    expect(of('A')).toMatchObject({ holds, busyMs: 3, dropped: 1 });
    void kernel.restart('A');
    const second = await vi.waitFor(() => {
      const w = workers.last('A');
      if (w === first) throw new Error('not yet');
      return w;
    });
    expect(of('A')).not.toHaveProperty('holds');
    expect(of('A')).not.toHaveProperty('busyMs');
    // Its own `ready` hasn't come.
    second.say('patch', patch(el(1, 'p')));
    expect(of('A')?.dropped).toBe(2);
    // The first one's last words, which were on their way.
    const now = of('A');
    first.ready();
    send(first, null);
    send(first, { v: 1, t: 'ready', p: { renderFmt: FMT } });
    send(first, { v: 1, t: 'error', p: { fatal: true, message: 'late' } });
    expect(of('A')).toEqual(now);
  });
});

describe('refused host calls', () => {
  it.each(['measure', 'focus', 'scrollIntoView', 'requestCanvas'])(
    '%s from a headless isolate: no_surface',
    (method) => {
      const w = setup().headless('A');
      w.ready();
      expect(call(w, method, '1')()).toEqual(
        refusal('no_surface', `${method}: a headless isolate has no surface (ADR 0008)`),
      );
    },
  );

  it.each([
    [
      'without the grant',
      false,
      false,
      '/a',
      'forbidden',
      'this isolate has no navigate grant (ADR 0002)',
    ],
    [
      'with routing off',
      true,
      false,
      '/a',
      'routing_disabled',
      'routing is off (KernelConfig.routing)',
    ],
    ['without an href', true, true, undefined, 'invalid', 'href must be a string'],
  ])('navigate %s: %s', (_name, navigate, routing, href, code, message) => {
    const onNavigate = vi.fn(() => true);
    const w = setup({ onNavigate, ...(routing ? {} : { routing: false }) }).headless('A', {
      grants: { publish: [], subscribe: [], navigate },
    });
    w.ready();
    expect(call(w, 'navigate', href)()).toEqual(refusal(code, `navigate: ${message}`));
    expect(onNavigate).not.toHaveBeenCalled();
  });

  it('a method this host does not know: unsupported', () => {
    const w = setup().headless('A');
    w.ready();
    expect(call(w, 'nope')()).toEqual(refusal('unsupported', 'Unknown host method "nope"'));
  });

  it('a node that was never rendered: not_found, in the frame', () => {
    const w = setup().visual('A');
    w.ready();
    for (const [method, node, message] of [
      ['measure', '9', 'measure: no rendered node "9"'],
      ['focus', 9, 'focus: no rendered node 9'],
      ['scrollIntoView', undefined, 'scrollIntoView: no rendered node undefined'],
      ['requestCanvas', '9', 'requestCanvas: no rendered <canvas> "9"'],
    ] as const) {
      const got = call(w, method, node);
      expect(got()).toEqual([]);
      frame();
      expect(got()).toEqual(refusal('not_found', message));
    }
    // This one is refused at once.
    expect(call(w, 'requestCanvas', 9)()).toEqual(
      refusal('not_found', 'requestCanvas: not a rendered node'),
    );
  });
});

describe('a beat', () => {
  it('brings its lag to the snapshot', () => {
    const { headless, of } = setup();
    const w = headless('A');
    w.ready();
    w.say('beat', { lagMs: 7 });
    expect(of('A')?.lagMs).toBe(7);
  });

  it('is known before the listeners it wakes run, and told after them', () => {
    const clock = holdClock();
    const { kernel, headless, of } = setup();
    const w = headless('A');
    w.ready();
    clock.forward(1000);
    clock.check();
    expect(of('A')?.state).toBe('blocked');
    const log: unknown[] = [];
    kernel.on('isolate:state', (e) => log.push([e.state, of('A')?.busyMs]));
    kernel.on('isolate:beat', (e) => log.push(['beat', e.busyMs]));
    w.say('beat', { lagMs: 0, idle: { sinceDeliveryMs: 0, inFlight: 0, holds: [], busyMs: 3 } });
    expect(log).toEqual([
      ['running', 3],
      ['beat', 3],
    ]);
  });
});

const report = (busyMs: number) => ({ sinceDeliveryMs: 0, inFlight: 0, holds: [], busyMs });

describe("a pool's beat", () => {
  it('leaves a member it does not name without a report, and does not lend it the worker’s', () => {
    const { headless, of } = setup();
    const w = headless('A', { pool: 'p' });
    headless('B', { pool: 'p' });
    for (const isolate of ['A', 'B'])
      send(w, { v: 1, t: 'ready', isolate, p: { renderFmt: 'none' } });
    const beat = (members: object) => ({ lagMs: 0, idle: report(9), members });
    w.say('beat', beat({ A: report(1), B: report(2) }));
    expect([of('A')?.busyMs, of('B')?.busyMs]).toEqual([1, 2]);
    w.say('beat', beat({ A: report(3) }));
    expect(of('A')?.busyMs).toBe(3);
    expect(of('B')).toMatchObject({ state: 'running' });
    expect(of('B')).not.toHaveProperty('busyMs');
  });
});

describe('answered host calls', () => {
  it('measure: the box from the corner of the surface', () => {
    const w = setup().visual('A');
    document.body.style.padding = '30px 0 0 20px';
    w.ready();
    const style = 'position: absolute; left: 7px; top: 5px; width: 40px; height: 20px';
    const box = { ...el(1, 'div'), attrs: [['style', style]] };
    w.say('patch', { fmt: FMT, batch: [['insert', 0, box, null]] });
    const got = call(w, 'measure', '1');
    frame();
    expect(got()).toEqual(answer({ ok: true, value: { x: 7, y: 5, width: 40, height: 20 } }));
  });

  it("requestCanvas: an isolate's end stops the size events of its own canvases, all of them", () => {
    const watching = new Set<Element>();
    vi.stubGlobal(
      'ResizeObserver',
      class {
        #el: Element | undefined;
        observe(target: Element): void {
          this.#el = target;
          watching.add(target);
        }
        disconnect(): void {
          if (this.#el) watching.delete(this.#el);
        }
      },
    );
    const { kernel, visual } = setup();
    for (const id of ['A', 'B']) {
      const w = visual(id);
      w.ready();
      w.say('patch', patch(el(1, 'canvas'), el(2, 'canvas')));
      call(w, 'requestCanvas', '1');
      call(w, 'requestCanvas', '2');
    }
    frame();
    expect(watching.size).toBe(4);
    const ofB = [...(shadow('B')?.querySelectorAll('canvas') ?? [])];
    void kernel.restart('A');
    expect([...watching]).toEqual(ofB);
  });

  it('requestCanvas: each canvas goes once, in the size asked for where that is one', () => {
    const w = setup().visual('A');
    w.ready();
    w.say('patch', patch(el(1, 'canvas'), el(2, 'canvas'), el(3, 'p')));
    const first = call(w, 'requestCanvas', '1', { width: 7, height: 0 });
    frame();
    const [a] = first();
    expect(a).toMatchObject({ t: 'result', re: 'c1', p: { ok: true } });
    expect(a?.p['value']).toBeInstanceOf(OffscreenCanvas);
    expect(a?.p['value']).toMatchObject({ width: 7, height: 150 });
    const again = call(w, 'requestCanvas', '1');
    frame();
    expect(again()).toEqual(
      refusal('invalid', 'requestCanvas: this canvas was already handed over'),
    );
    const other = call(w, 'requestCanvas', '2', { width: 1.5, height: 9 });
    frame();
    expect(other()[0]?.p['value']).toMatchObject({ width: 300, height: 9 });
    const none = call(w, 'requestCanvas', '3');
    frame();
    expect(none()).toEqual(refusal('not_found', 'requestCanvas: no rendered <canvas> "3"'));
  });

  it('scrollIntoView passes on only what the DOM knows, and focus and scrollIntoView answer null', () => {
    const w = setup().visual('A');
    w.ready();
    w.say('patch', patch(el(1, 'input')));
    const scroll = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(() => {});
    const scrolled = call(w, 'scrollIntoView', '1', { block: 'end', inline: 'x', other: 1 });
    frame();
    expect(scroll.mock.calls).toEqual([[{ block: 'end' }]]);
    expect(scrolled()).toEqual(answer({ ok: true, value: null }));
    const focused = call(w, 'focus', '1');
    frame();
    expect(focused()).toEqual(answer({ ok: true, value: null }));
    expect(scroll).toHaveBeenCalledTimes(1);
    expect(shadow('A')?.activeElement?.localName).toBe('input');
  });

  it('a focus listener that stops the isolate: the answer goes to its worker, which is still there', () => {
    const { kernel, visual } = setup();
    const w = visual('A');
    w.ready();
    w.say('patch', patch(el(1, 'input')));
    document.body.addEventListener('focusin', () => void kernel.stop('A'), { once: true });
    const got = call(w, 'focus', '1');
    frame();
    expect(got()).toMatchObject([{ t: 'shutdown' }, { t: 'result', p: { ok: true, value: null } }]);
  });

  it('navigate asks with the isolate, `replace` only when `true`, and a state only when given', async () => {
    const asked: NavigateRequest[] = [];
    const { headless } = setup({
      onNavigate: (r) => {
        asked.push(r);
        return !r.href.endsWith('/no');
      },
    });
    const w = headless('A', { grants: { publish: [], subscribe: [], navigate: true } });
    w.ready();
    const rows = [
      [['/a'], { href: absolute('/a'), replace: false, from: 'A' }, true],
      [
        ['/b', { replace: true, state: null }],
        { href: absolute('/b'), replace: true, state: null, from: 'A' },
        true,
      ],
      [['/c', { replace: 1 }], { href: absolute('/c'), replace: false, from: 'A' }, true],
      [['/no', 5], { href: absolute('/no'), replace: false, from: 'A' }, false],
    ] as const;
    for (const [args, request, value] of rows) {
      asked.length = 0;
      const got = call(w, 'navigate', ...args);
      // oxlint-disable-next-line no-await-in-loop -- one call after the other
      await vi.waitFor(() => expect(got()).toEqual(answer({ ok: true, value })));
      expect(asked).toStrictEqual([request]);
    }
    const away = call(w, 'navigate', 'https://other.test/');
    await vi.waitFor(() =>
      expect(away()).toMatchObject([{ p: { ok: false, error: { code: 'cross_origin' } } }]),
    );
  });
});

describe('an answer that comes after a restart', () => {
  it('goes to the worker the isolate has by then', async () => {
    const say: ((ok: boolean) => void)[] = [];
    const { kernel, headless, workers } = setup({
      onNavigate: () => new Promise<boolean>((r) => void say.push(r)),
    });
    const first = headless('A', { grants: { publish: [], subscribe: [], navigate: true } });
    first.ready();
    const toFirst = call(first, 'navigate', '/a');
    void kernel.restart('A');
    const second = await vi.waitFor(() => {
      const w = workers.last('A');
      if (w === first) throw new Error('not yet');
      return w;
    });
    const from = second.got.length;
    for (const fn of say) fn(true);
    await vi.waitFor(() =>
      expect(second.got.slice(from)).toEqual(answer({ ok: true, value: true })),
    );
    expect(toFirst()).toEqual([]);
  });
});

describe('`ready`', () => {
  it('in a format this host does not read, and of a version it does not run: fails for the format', () => {
    const { kernel, visual, headless } = setup();
    const failed: unknown[] = [];
    kernel.on('isolate:failed', (e) => failed.push(e));
    visual('V').say('ready', { renderFmt: 'none', requires: '99.0' });
    headless('H').say('ready', { renderFmt: FMT, requires: '99.0' });
    headless('N').say('ready', { renderFmt: 'none', requires: '99.0' });
    expect(failed).toMatchObject([
      {
        id: 'V',
        reason: 'render_format_mismatch',
        message: `The isolate renders "none"; this host speaks ${FMT}`,
      },
      {
        id: 'H',
        reason: 'render_format_mismatch',
        message: `The isolate renders "${FMT}"; this host speaks 'none' (headless)`,
      },
      { id: 'N', reason: 'runtime_too_old' },
    ]);
    expect(failed[2]).toHaveProperty(
      'message',
      expect.stringMatching(/^"N" was built for 99.0, .* \(ADR 0012\)$/),
    );
  });

  it('from a bootstrap marked as the tiny entry that is not: one warning for all isolates', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { headless } = setup({ workers: { isolateBootstrap: 'unused.js#isoloop-entry' } });
    const [a, b] = [headless('A'), headless('B')];
    a.say('ready', { renderFmt: 'none', entry: true });
    // Refused, so nothing is made of its bootstrap.
    headless('X').say('ready', { renderFmt: FMT });
    expect(warn).not.toHaveBeenCalled();
    b.ready();
    headless('C').say('ready', { renderFmt: 'none' });
    headless('D').say('ready', { renderFmt: 'none' });
    expect(warn.mock.calls).toEqual([
      [
        "Isoloop: workers.isolateBootstrap ends in #isoloop-entry but doesn't start @isoloop/runtime/worker; memory per isolate is off (ADR 0020)",
      ],
    ]);
  });
});

const held = (ageMs: number) => ({
  lagMs: 0,
  idle: { sinceDeliveryMs: 0, inFlight: 0, holds: [{ ageMs: 1 }, { ageMs }] },
});

describe('with `dev`, the console warns once per isolate', () => {
  const overTen = 10 * 60_000 + 1;
  const both = (w: StandInWorker): void => {
    w.ready();
    w.say('beat', held(overTen));
    w.say('patch', { ...patch(), head: ['title'] });
  };

  it('of keepAwake() held for over 10 minutes', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { headless } = setup({ dev: true });
    for (const id of ['A', 'B']) {
      const w = headless(id);
      w.ready();
      w.say('beat', held(overTen - 1));
      expect(warn).not.toHaveBeenCalled();
      w.say('beat', held(overTen));
      w.say('beat', held(overTen));
      expect(warn.mock.calls.splice(0)).toEqual([
        [
          `[isoloop] "${id}" has held keepAwake() for over 10 minutes; it can't be suspended (ADR 0001).`,
        ],
      ]);
    }
  });

  it('of tags in document.head', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { visual } = setup({ dev: true });
    for (const id of ['A', 'B']) {
      const w = visual(id);
      w.ready();
      w.say('patch', patch());
      w.say('patch', { ...patch(), head: ['title', 'BAD', 'meta'] });
      w.say('patch', { ...patch(), head: ['link'] });
      expect(warn.mock.calls.splice(0)).toEqual([
        [
          `[isoloop] "${id}" put <title>, <meta> into document.head; Isoloop doesn't render an isolate's head, so it stays in the worker (M3a).`,
        ],
      ]);
    }
  });

  it('and not again after a restart', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { kernel, visual, workers } = setup({ dev: true });
    const first = visual('A');
    both(first);
    expect(warn).toHaveBeenCalledTimes(2);
    void kernel.restart('A');
    both(
      await vi.waitFor(() => {
        const w = workers.last('A');
        if (w === first) throw new Error('not yet');
        return w;
      }),
    );
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it('and not without `dev`', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const w = setup().visual('A');
    w.ready();
    w.say('beat', held(overTen));
    w.say('patch', { ...patch(), head: ['title'] });
    expect(warn).not.toHaveBeenCalled();
  });
});
