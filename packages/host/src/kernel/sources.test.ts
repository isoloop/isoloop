// Source schemes in core (ADR 0027, points 1 to 4): config checks, the
// `invalid_manifest` for an unknown scheme, what `init` carries, and loading
// through a test scheme on the real runtime: alone, in a pool, and failing.
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createKernel,
  KernelError,
  type Kernel,
  type KernelConfig,
  type KernelEvents,
} from '../index';
import { srcKind, type SourceScheme } from './sources';

const bootstrap = `${new URL('../../../runtime/src/bootstrap.ts', import.meta.url).href}?worker_file&type=module`;
const loader = new URL('../__fixtures__/source-loader.ts', import.meta.url).href;
const counter = new URL('../__fixtures__/counter.ts', import.meta.url).href;

const kernels: Kernel[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(kernels.splice(0).map((k) => k.destroy()));
  document.body.replaceChildren();
});

function kernel(config: Partial<KernelConfig> = {}): Kernel {
  const k = createKernel({
    workers: { isolateBootstrap: bootstrap },
    heartbeat: { everyMs: 50, blockedAfterMs: 200, killAfterMs: 600 },
    supervisor: { backoff: { initialMs: 20, maxMs: 20 } },
    ...config,
  });
  kernels.push(k);
  return k;
}

const errorOf = (fn: () => unknown): KernelError | undefined => {
  try {
    fn();
  } catch (err) {
    if (err instanceof KernelError) return err;
    throw err;
  }
  return undefined;
};

const until = (ok: () => boolean, timeout = 5000) => vi.waitUntil(ok, { timeout, interval: 10 });

describe('KernelConfig.sources (ADR 0027, point 2)', () => {
  it('takes a lowercase letter, then lowercase letters, digits and -', () => {
    expect(
      errorOf(() =>
        kernel({
          sources: { mf: { loader }, 'a-1': { loader, data: { x: [1] } }, 'x1-': { loader } },
        }),
      ),
    ).toBeUndefined();
  });

  it.each(['1x', '-x'])('rejects the name %j, which starts with a digit or -', (name) => {
    expect(errorOf(() => kernel({ sources: { [name]: { loader } } }))?.code).toBe('invalid_config');
  });

  it.each(['MF', 'a_b', '', 'a.b', 'a+b'])('rejects the name %j with invalid_config', (name) => {
    expect(errorOf(() => kernel({ sources: { [name]: { loader } } }))?.code).toBe('invalid_config');
  });

  it.each(['http', 'https', 'blob', 'data', 'file', 'isoloop'])(
    'rejects the reserved name %s with invalid_config',
    (name) => {
      const err = errorOf(() => kernel({ sources: { [name]: { loader } } }));
      expect(err?.code).toBe('invalid_config');
      expect(err?.message).toContain('reserved');
    },
  );

  it('needs a loader URL', () => {
    // A malformed entry on purpose, past the types.
    const bad: Partial<KernelConfig> = {};
    Reflect.set(bad, 'sources', { t: {} });
    expect(errorOf(() => kernel(bad))?.code).toBe('invalid_config');
    expect(errorOf(() => kernel({ sources: { t: { loader: '' } } }))?.code).toBe('invalid_config');
  });

  it('refuses data that structuredClone refuses, such as a function', () => {
    const err = errorOf(() => kernel({ sources: { t: { loader, data: { f: () => 1 } } } }));
    expect(err?.code).toBe('invalid_config');
    expect(err?.message).toContain('sources.t');
  });
});

describe('a src with a scheme', () => {
  it('reads registered schemes, URL schemes and the rest (srcKind)', () => {
    const s = { mf: { loader } };
    expect(srcKind('mf:editor/Editor.isolate', s)).toEqual({
      kind: 'scheme',
      scheme: 'mf',
      rest: 'editor/Editor.isolate',
    });
    for (const src of [
      'https://x.test/a.js',
      'HTTP://x.test/a.js',
      'blob:abc',
      'data:text/javascript,',
      'file:///a.js',
      './a.js',
      '/a.js',
      'a.js',
      'chrome-extension://abc/a.js',
    ])
      expect(srcKind(src, s)).toEqual({ kind: 'url' });
    expect(srcKind('mff:editor/X', s)).toEqual({ kind: 'unknown', scheme: 'mff' });
    expect(srcKind('isoloop:x', s)).toEqual({ kind: 'unknown', scheme: 'isoloop' });
  });

  it('makes spawn throw invalid_manifest for an unknown scheme, naming it', () => {
    const k = kernel({ sources: { mf: { loader } } });
    const err = errorOf(() => k.spawn({ id: 'A', src: 'mff:editor/Editor.isolate' }));
    expect(err?.code).toBe('invalid_manifest');
    expect(err?.message).toContain('"mff"');
    expect(errorOf(() => kernel().spawn({ id: 'B', src: 'mf:x' }))?.code).toBe('invalid_manifest');
    expect(errorOf(() => k.spawn({ id: 'C', src: counter }))).toBeUndefined();
  });

  it('sends src as written, with the absolute loader URL and the data, in init', async () => {
    const post = vi.spyOn(Worker.prototype, 'postMessage');
    const inits = (): unknown[] =>
      post.mock.calls
        .map((c): unknown => c[0])
        .filter((m) => typeof m === 'object' && m !== null && Reflect.get(m, 't') === 'init')
        .map((m): unknown =>
          typeof m === 'object' && m !== null ? Reflect.get(m, 'p') : undefined,
        );
    const relative = new URL(loader).pathname;
    const k = kernel({ sources: { t: { loader: relative, data: { n: 1 } } } });
    k.spawn({ id: 'A', src: 't:part/one' });
    k.spawn({ id: 'B', src: counter });
    await until(() => inits().length === 2);
    const [a, b] = inits();
    expect(a).toMatchObject({
      src: 't:part/one',
      source: {
        scheme: 't',
        loader: new URL(relative, document.baseURI).href,
        rest: 'part/one',
        data: { n: 1 },
      },
    });
    expect(b).toMatchObject({ src: counter });
    expect(b).not.toHaveProperty('source');
  });
});

function visual(k: Kernel) {
  const surfaces = new Map<string, HTMLElement>();
  const spawn = (id: string, src: string, pool?: string): void => {
    const surface = document.createElement('section');
    document.body.append(surface);
    surfaces.set(id, surface);
    k.spawn({ id, src, surface, ...(pool === undefined ? {} : { pool }) });
  };
  const text = (id: string) =>
    surfaces.get(id)?.querySelector('iso-surface')?.shadowRoot?.querySelector('.src')
      ?.textContent ?? undefined;
  return { spawn, text };
}

describe('the inspection feed shows the source (ADR 0027, point 11)', () => {
  it('gives a scheme isolate source { scheme, detail }, and a URL isolate none', () => {
    const k = kernel({ sources: { t: { loader } } });
    k.spawn({ id: 'A', src: 't:part/one' });
    k.spawn({ id: 'B', src: counter });
    const snap = k.inspect().snapshot();
    expect(snap.isolates.find((i) => i.id === 'A')?.source).toEqual({
      scheme: 't',
      detail: 'part/one',
    });
    const b = snap.isolates.find((i) => i.id === 'B');
    expect(b).toBeDefined();
    expect(b).not.toHaveProperty('source');
    // The kernel's own snapshot keeps its shape.
    expect(k.isolates().find((i) => i.id === 'A')).not.toHaveProperty('source');
    expect(structuredClone(snap)).toEqual(snap);
  });

  it("shows the scheme's detail(rest), and rest when detail throws", () => {
    const k = kernel({
      sources: {
        t: { loader, detail: (rest) => `where:${rest}` },
        u: {
          loader,
          detail: () => {
            throw new Error('no detail');
          },
        },
      },
    });
    k.spawn({ id: 'A', src: 't:part/one' });
    k.spawn({ id: 'B', src: 'u:part/two' });
    const snap = k.inspect().snapshot();
    const detailOf = (id: string) => snap.isolates.find((i) => i.id === id)?.source?.detail;
    expect(detailOf('A')).toBe('where:part/one');
    expect(detailOf('B')).toBe('part/two');
  });

  it('refuses a detail that is not a function with invalid_config', () => {
    // Malformed config, which the types would refuse, so through Reflect.
    const sources: Record<string, SourceScheme> = {};
    Reflect.set(sources, 't', { loader, detail: 'x' });
    expect(errorOf(() => kernel({ sources }))?.code).toBe('invalid_config');
  });
});

describe('loading through a scheme (ADR 0027, points 3 and 4)', () => {
  it('starts an isolate from what the loader returns', async () => {
    const k = kernel({ sources: { t: { loader, data: { team: 'a' } } } });
    const { spawn, text } = visual(k);
    spawn('A', 't:part/one');
    await until(() => text('A') !== undefined);
    expect(text('A')).toBe('part/one|{"team":"a"}|imports=1|load=1');
    expect(k.isolates().find((s) => s.id === 'A')?.state).toBe('running');
  });

  it("imports the loader once per worker, and a pool's members share it", async () => {
    const k = kernel({ sources: { t: { loader } } });
    const { spawn, text } = visual(k);
    spawn('P1', 't:one', 'p');
    spawn('P2', 't:two', 'p');
    spawn('O', 't:own');
    await until(() => ['P1', 'P2', 'O'].every((id) => text(id) !== undefined));
    expect(k.debug.workers()).toEqual({ live: 2, pools: { p: ['P1', 'P2'] } });
    // One import in the pool's worker; its second load sees the first's state.
    const pooled = [text('P1'), text('P2')];
    expect(pooled.every((t) => t?.includes('|imports=1|'))).toBe(true);
    expect(new Set(pooled.map((t) => t?.slice(-6)))).toEqual(new Set(['load=1', 'load=2']));
    expect(text('O')).toBe('own|null|imports=1|load=1');
  });

  it.each(['throws', 'rejects'])(
    'a loader that %s fails the isolate as a failed import does',
    async (rest) => {
      const k = kernel({
        sources: { t: { loader } },
        supervisor: { maxRestarts: 1, backoff: { initialMs: 20, maxMs: 20 } },
      });
      const crashes: KernelEvents['isolate:crash'][] = [];
      k.on('isolate:crash', (e) => crashes.push(e));
      const a = k.spawn({ id: 'A', src: `t:${rest}` });
      await until(() => a.snapshot().state === 'failed');
      expect(crashes.length).toBe(2);
      for (const c of crashes) {
        expect(c.reason).toBe('error');
        expect(c.message).toContain(
          `Could not load t:${rest} through the "t" scheme: no part named ${rest}`,
        );
      }
    },
  );

  it('a loader module that fails to import is named', async () => {
    // Built so the layout check doesn't take it for a path that should exist.
    const missing = `${new URL('../__fixtures__/', import.meta.url).href}no-such-loader.ts`;
    const k = kernel({ sources: { t: { loader: missing } }, supervisor: { strategy: 'never' } });
    const crashes: KernelEvents['isolate:crash'][] = [];
    k.on('isolate:crash', (e) => crashes.push(e));
    k.spawn({ id: 'A', src: 't:x' });
    await until(() => crashes.length === 1);
    expect(crashes[0]?.message).toContain(`could not import its loader ${missing}`);
  });
});
