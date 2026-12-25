// The `mf` scheme end to end (ADR 0027, points 5 to 7): a kernel with
// `mfSource`, isolates whose `src` is `mf:<remote>/<expose>`, loaded in their
// workers through the test loader entry (src/__fixtures__/mf-loader.ts), on
// all three engines.
import { createKernel, type Kernel, type KernelEvents } from '@isoloop/host';
import { afterEach, describe, expect, inject, it, vi } from 'vitest';
import { CHANNEL } from '../__fixtures__/remotes/lazy/channel';
import { mfSource } from '../index';

const bootstrap = `${new URL('../../../runtime/src/bootstrap.ts', import.meta.url).href}?worker_file&type=module`;
const loader = new URL('../__fixtures__/mf-loader.ts', import.meta.url).href;
const fake = new URL('../__fixtures__/fake-remote.ts', import.meta.url).href;
const plain = new URL('../__fixtures__/plain-remote.ts', import.meta.url).href;
// Built, and served from their own origin, by the project's global setup.
const built = (name: string) => `${inject('remotes')}${name}/remoteEntry.js`;

const kernels: Kernel[] = [];
afterEach(async () => {
  await Promise.all(kernels.splice(0).map((k) => k.destroy()));
  document.body.replaceChildren();
});

function kernel(loaderUrl = loader): Kernel {
  const k = createKernel({
    workers: { isolateBootstrap: bootstrap },
    heartbeat: { everyMs: 50, blockedAfterMs: 1000, killAfterMs: 3000 },
    supervisor: { strategy: 'never' },
    sources: {
      mf: mfSource({
        loader: loaderUrl,
        remotes: {
          fake: { entry: fake },
          plain: { entry: plain },
          vite: { entry: built('vite') },
          rsbuild: { entry: built('rsbuild') },
          viteNs: { entry: built('viteNs') },
          rsbuildNs: { entry: built('rsbuildNs') },
          viteVersion: { entry: built('viteVersion') },
          rsbuildVersion: { entry: built('rsbuildVersion') },
          viteOuter: { entry: built('viteOuter') },
          rsbuildOuter: { entry: built('rsbuildOuter') },
          viteOuterLate: { entry: built('viteOuterLate') },
          rsbuildOuterLate: { entry: built('rsbuildOuterLate') },
          viteTwin: { entry: built('viteTwin') },
          rsbuildTwin: { entry: built('rsbuildTwin') },
          viteNone: { entry: built('viteNone') },
          rsbuildNone: { entry: built('rsbuildNone') },
          legacy: { entry: built('rsbuildVar') },
        },
      }),
    },
  });
  kernels.push(k);
  return k;
}

/** The message when `build` shares the probe at `theirs`, and the loader provides it at `mine`. */
const DIFFERS = (build: string, theirs: string, mine: string, pkg = 'iso-fixture-probe') =>
  `mf: the loader provides "${pkg}" ${mine}, but "${build}Remote" shares ${theirs}`;

const until = (ok: () => boolean, timeout = 10_000) => vi.waitUntil(ok, { timeout, interval: 10 });

function visual(k: Kernel) {
  const surfaces = new Map<string, HTMLElement>();
  const spawn = (id: string, src: string, pool?: string): void => {
    const surface = document.createElement('section');
    document.body.append(surface);
    surfaces.set(id, surface);
    k.spawn({ id, src, surface, ...(pool === undefined ? {} : { pool }) });
  };
  const shown = (id: string, cls: string) =>
    surfaces.get(id)?.querySelector('iso-surface')?.shadowRoot?.querySelector(`.${cls}`)
      ?.textContent ?? undefined;
  const text = (id: string) => shown(id, 'src');
  const warnings = (id: string) => shown(id, 'warnings');
  const sub = (id: string) => shown(id, 'sub');
  const subWarnings = (id: string) => shown(id, 'sub-warnings');
  const nover = (id: string) => shown(id, 'nover');
  const noverWarnings = (id: string) => shown(id, 'nover-warnings');
  /** The computed colour of what `id`'s surface shows with class `cls`. */
  const color = (id: string, cls: string) => {
    const el = surfaces.get(id)?.querySelector('iso-surface')?.shadowRoot?.querySelector(`.${cls}`);
    return el ? getComputedStyle(el).color : undefined;
  };
  return { spawn, shown, color, text, warnings, sub, subWarnings, nover, noverWarnings };
}

/** The computed colour of what the first surface shows with class `cls`. */
function colorOf(cls: string): string | undefined {
  const el = document.querySelector('iso-surface')?.shadowRoot?.querySelector(`.${cls}`);
  return el ? getComputedStyle(el).color : undefined;
}

async function crashOf(src: string): Promise<string> {
  const k = kernel();
  const crashes: KernelEvents['isolate:crash'][] = [];
  k.on('isolate:crash', (e) => crashes.push(e));
  k.spawn({ id: 'A', src });
  await until(() => crashes.length > 0);
  return crashes[0]?.message ?? '';
}

describe('mfSource', () => {
  it('resolves entries against the document and keeps the loader', () => {
    const scheme = mfSource({ loader, remotes: { a: { entry: '/x/remoteEntry.js' } } });
    const entry = new URL('/x/remoteEntry.js', document.baseURI).href;
    expect(scheme).toMatchObject({ loader, data: { remotes: { a: { entry } } } });
    expect(structuredClone(scheme.data)).toEqual(scheme.data);
  });

  it("gives the feed the remote's entry URL as an mf isolate's source", () => {
    const k = kernel();
    k.spawn({ id: 'V', src: 'mf:vite/Hello.isolate' });
    k.spawn({ id: 'N', src: 'mf:nobody/X' });
    const isolates = k.inspect().snapshot().isolates;
    expect(isolates.find((i) => i.id === 'V')?.source).toEqual({
      scheme: 'mf',
      detail: built('vite'),
    });
    // A remote it doesn't know shows the src as written.
    expect(isolates.find((i) => i.id === 'N')?.source).toEqual({
      scheme: 'mf',
      detail: 'nobody/X',
    });
  });

  it.each([
    [{ loader: '', remotes: {} }, '`loader` must be'],
    [{ loader, remotes: { 'a/b': { entry: fake } } }, "isn't a remote name"],
    [{ loader, remotes: { a: { entry: 'http://[' } } }, "isn't a URL"],
  ])('refuses %j', (o, message) => {
    expect(() => mfSource(o)).toThrow(message);
  });
});

describe('isolates from Module Federation remotes', () => {
  it.each([
    ['fake', 'fake|probe=loader|inits=1'],
    ['vite', 'vite|probe=loader'],
    ['rsbuild', 'rsbuild|probe=loader'],
  ])("loads the %s remote's isolate with the loader's shared module", async (remote, shown) => {
    const { spawn, text } = visual(kernel());
    spawn('A', `mf:${remote}/Hello.isolate`);
    await until(() => text('A') !== undefined);
    expect(text('A')).toBe(shown);
  });

  it("gives a pool's members one federation instance, and an own worker its own", async () => {
    const k = kernel();
    const { spawn, text } = visual(k);
    spawn('P1', 'mf:fake/Hello.isolate', 'p');
    spawn('P2', 'mf:fake/Hello.isolate', 'p');
    spawn('V', 'mf:vite/Hello.isolate', 'p');
    spawn('O', 'mf:fake/Hello.isolate');
    await until(() => ['P1', 'P2', 'V', 'O'].every((id) => text(id) !== undefined));
    expect(k.debug.workers()).toEqual({ live: 2, pools: { p: ['P1', 'P2', 'V'] } });
    // Two instances in one worker would init the fake remote twice.
    expect([text('P1'), text('P2'), text('V'), text('O')]).toEqual([
      'fake|probe=loader|inits=1',
      'fake|probe=loader|inits=1',
      'vite|probe=loader',
      'fake|probe=loader|inits=1',
    ]);
  });

  // Each case in a worker of its own, so a realm holds one loader's share
  // scope, as an app's worker does. The remotes are built with the probe's
  // 1.0.0 and `requiredVersion: '^1.0.0'`, so the loader's 0.9.0 is lower
  // than their copy and its 1.1.0 higher. Which copy a remote uses is its
  // bundler's runtime's choice; the suite pins it, so a bump that changes it
  // fails here.
  it.each([
    ['vite', '0.9.0', 'own'],
    ['vite', '1.1.0', 'loader'],
    ['rsbuild', '0.9.0', 'own'],
    ['rsbuild', '1.1.0', 'loader'],
    // Above the remote's `requiredVersion` range (^1.0.0): both runtimes still
    // give the remote the loader's copy, since the module is a singleton.
    ['vite', '2.0.0', 'loader'],
    ['rsbuild', '2.0.0', 'loader'],
  ])(
    'the %s remote, with the loader at %s, uses the %s copy, and the message gives both versions',
    async (remote, mine, copy) => {
      const k = kernel(`${loader}#probe=${mine}`);
      const crashes: string[] = [];
      k.on('isolate:crash', (e) => crashes.push(e.message));
      const { spawn, text, warnings } = visual(k);
      spawn('A', `mf:${remote}/Hello.isolate`);
      await until(() => text('A') !== undefined || crashes.length > 0);
      expect(crashes).toEqual([]);
      expect({ shown: text('A'), said: warnings('A') }).toEqual({
        shown: `${remote}|probe=${copy}`,
        said: DIFFERS(remote, '1.0.0', mine),
      });
    },
  );

  // A subpath with a package.json of its own (`iso-fixture-probe/sub` is
  // 0.5.0, its root 1.0.0), as `preact/hooks` has. The loader gives it 9.9.9,
  // so the message shows the version each bundler recorded for the remote's
  // copy. Vite records the package root's version; Rsbuild reads the
  // subpath's own package.json, so the two differ.
  it.each([
    ['vite', '1.0.0'],
    ['rsbuild', '0.5.0'],
  ])(
    'the %s remote records %s for a subpath, and the loader provides another',
    async (remote, recorded) => {
      const { spawn, text, sub, subWarnings } = visual(kernel(`${loader}#probe=1.0.0&sub=9.9.9`));
      spawn('A', `mf:${remote}/Hello.isolate`);
      await until(() => text('A') !== undefined);
      expect({ sub: sub('A'), said: subWarnings('A') }).toEqual({
        sub: 'sub=loader',
        said: DIFFERS(remote, recorded, '9.9.9', 'iso-fixture-probe/sub'),
      });
    },
  );

  // A subpath whose package.json has no `version` (preact 11's shape): the
  // loader gives it 9.9.9, so the message shows what each bundler recorded.
  it.each([
    ['vite', '1.0.0'],
    ['rsbuild', '1.0.0'],
  ])(
    "the %s remote records %s, the root's, for a subpath without a version",
    async (remote, recorded) => {
      const { spawn, text, nover, noverWarnings } = visual(kernel());
      spawn('A', `mf:${remote}/Hello.isolate`);
      await until(() => text('A') !== undefined);
      expect({ nover: nover('A'), said: noverWarnings('A') }).toEqual({
        nover: 'nover=loader',
        said: DIFFERS(remote, recorded, '9.9.9', 'iso-fixture-probe/nover'),
      });
    },
  );

  // A `version` in the remote's share config (3.0.0, which no package.json
  // has) is what the remote records for the probe and both subpaths. The
  // loader is at 9.9.9, so the message shows what each bundler recorded.
  it.each(['viteVersion', 'rsbuildVersion'])(
    'the %s remote records the `version` set in its share config',
    async (remote) => {
      const { spawn, text, warnings, subWarnings, noverWarnings } = visual(
        kernel(`${loader}#probe=9.9.9&sub=9.9.9`),
      );
      spawn('A', `mf:${remote}/Hello.isolate`);
      await until(() => text('A') !== undefined);
      const said = (pkg: string) => DIFFERS(remote, '3.0.0', '9.9.9', pkg);
      expect({ probe: warnings('A'), sub: subWarnings('A'), nover: noverWarnings('A') }).toEqual({
        probe: said('iso-fixture-probe'),
        sub: said('iso-fixture-probe/sub'),
        nover: said('iso-fixture-probe/nover'),
      });
    },
  );

  // Remotes that share without `singleton`, built against `^1.0.0`: the
  // runtimes judge the loader's copy by version and range, and differ.
  // Measured: at 1.0.0 (equal) both take the loader's copy; at 1.1.0 (in
  // range) Rsbuild takes it and Vite keeps its own; at 2.0.0 (out of range)
  // both keep their own. The message is the same whichever copy they use.
  it.each([
    ['viteNs', '1.0.0', 'loader'],
    ['rsbuildNs', '1.0.0', 'loader'],
    ['viteNs', '1.1.0', 'own'],
    ['rsbuildNs', '1.1.0', 'loader'],
    ['viteNs', '2.0.0', 'own'],
    ['rsbuildNs', '2.0.0', 'own'],
  ])('the %s remote, with the loader at %s, uses the %s copy', async (remote, mine, copy) => {
    const { spawn, text, warnings } = visual(kernel(`${loader}#probe=${mine}`));
    spawn('A', `mf:${remote}/Hello.isolate`);
    await until(() => text('A') !== undefined);
    expect({ shown: text('A'), said: warnings('A') }).toEqual({
      shown: `${remote}|probe=${copy}`,
      said: mine === '1.0.0' ? '' : DIFFERS(remote, '1.0.0', mine),
    });
  });

  // A lazy import in the remote's isolate whose chunk has dependencies (a
  // chunk with imports, and CSS): Vite's preload helper looks for the page's
  // document for those, which an isolate's worker doesn't have. The remote is
  // built with `isoloop()`, as the guide's config is, so the import goes
  // straight to the chunk, in a surface and headless.
  it.each([
    ['in a surface', true],
    ['headless', false],
  ])("loads the Vite remote's lazy chunks with dependencies, %s", async (_, inSurface) => {
    const k = kernel();
    const crashes: string[] = [];
    k.on('isolate:crash', (e) => crashes.push(e.message));
    const posted: unknown[] = [];
    const channel = new BroadcastChannel(CHANNEL);
    channel.addEventListener('message', (e: MessageEvent) => posted.push(e.data));
    try {
      const { spawn, shown } = visual(k);
      if (inSurface) spawn('L', 'mf:vite/Lazy.isolate');
      else k.spawn({ id: 'L', src: 'mf:vite/Lazy.isolate' });
      // The message can come before the surface shows what the isolate rendered.
      const done = () => posted.length > 0 && (!inSurface || shown('L', 'lazy') !== undefined);
      await until(() => done() || crashes.length > 0);
      expect(crashes).toEqual([]);
      const got = 'a:shared+b:shared+styled';
      expect(posted).toEqual([{ visual: inSurface, got }]);
      if (inSurface) {
        expect(shown('L', 'lazy')).toBe(got);
        // The chunk loaded, but the CSS it imports isn't applied in an isolate.
        const el = document.querySelector('iso-surface')?.shadowRoot?.querySelector('.lazy');
        expect(el).toBeInstanceOf(Element);
        // look.css sets `rebeccapurple`.
        if (el) expect(getComputedStyle(el).color).not.toBe('rgb(102, 51, 153)');
      }
    } finally {
      channel.close();
    }
  });

  // Pins Rsbuild's CSS runtime, as the `var` entry's refusal pins its entry
  // format: for a chunk with CSS it adds a `<link>` to the page when there is
  // a `document`, which the worker's DOM can't do, so the guide says to keep
  // CSS imports out of an Rsbuild remote's isolates. A bump of the bundler or
  // the federation runtime that changes it fails here (ADR 0027, point 9).
  it("crashes the Rsbuild remote's isolate that imports CSS, in a surface", async () => {
    const k = kernel();
    const crashes: string[] = [];
    k.on('isolate:crash', (e) => crashes.push(e.message));
    visual(k).spawn('S', 'mf:rsbuild/Styled.isolate');
    await until(() => crashes.length > 0);
    // On load, from the CSS the exposed module imports statically.
    expect(crashes).toEqual([expect.stringContaining('could not load ./Styled.isolate')]);
    expect(crashes[0]).toContain('document.getElementsByTagName is not a function');
  });

  // The same, for CSS that only a lazy chunk imports: the `import()` fails.
  it("crashes the Rsbuild remote's isolate that lazy-imports CSS, in a surface", async () => {
    const k = kernel();
    const crashes: string[] = [];
    k.on('isolate:crash', (e) => crashes.push(e.message));
    visual(k).spawn('L', 'mf:rsbuild/Lazy.isolate');
    await until(() => crashes.length > 0);
    expect(crashes).toEqual([expect.stringContaining('start() threw')]);
    expect(crashes[0]).toContain('document.getElementsByTagName is not a function');
  });

  // With no `document` in the worker, Rsbuild's CSS runtime does nothing.
  it('loads that isolate headless, in a worker of its own', async () => {
    const k = kernel();
    const crashes: string[] = [];
    k.on('isolate:crash', (e) => crashes.push(e.message));
    const posted: unknown[] = [];
    const channel = new BroadcastChannel(CHANNEL);
    channel.addEventListener('message', (e: MessageEvent) => posted.push(e.data));
    try {
      k.spawn({ id: 'S', src: 'mf:rsbuild/Styled.isolate' });
      await until(() => posted.length > 0 || crashes.length > 0);
      expect(crashes).toEqual([]);
      expect(posted).toEqual([{ visual: false, got: 'styled' }]);
    } finally {
      channel.close();
    }
  });

  // In a pool, Rsbuild's CSS runtime looks for a `document` once, when the
  // remote's entry runs in the shared worker, and the worker has one from its
  // first member with a surface. So the member that loads the remote first
  // decides for the others.
  it('loads CSS-importing members in surfaces without the CSS, after a headless member loaded the Rsbuild remote', async () => {
    const k = kernel();
    const crashes: string[] = [];
    k.on('isolate:crash', (e) => crashes.push(`${e.id}: ${e.message}`));
    const ready: string[] = [];
    k.on('isolate:ready', (e) => ready.push(e.id));
    const { spawn, shown, color } = visual(k);
    // No CSS of its own, so only the entry has run when the surfaces come.
    k.spawn({ id: 'H', src: 'mf:rsbuild/Hello.isolate', pool: 'p' });
    await until(() => ready.includes('H') || crashes.length > 0);
    spawn('S', 'mf:rsbuild/Styled.isolate', 'p');
    spawn('L', 'mf:rsbuild/Lazy.isolate', 'p');
    const drawn = [
      ['S', 'static'],
      ['S', 'lazy'],
      ['L', 'lazy'],
    ] as const;
    await until(
      () => drawn.every(([id, cls]) => shown(id, cls) !== undefined) || crashes.length > 0,
    );
    expect(crashes).toEqual([]);
    expect(k.debug.workers()).toEqual({ live: 1, pools: { p: ['H', 'S', 'L'] } });
    // static.css and look.css set `rebeccapurple`.
    for (const [id, cls] of drawn) {
      expect(color(id, cls)).toBeDefined();
      expect(color(id, cls)).not.toBe('rgb(102, 51, 153)');
    }
  });

  it('crashes a headless member that imports CSS, after a member in a surface loaded the Rsbuild remote', async () => {
    const k = kernel();
    const crashes: KernelEvents['isolate:crash'][] = [];
    k.on('isolate:crash', (e) => crashes.push(e));
    const ready: string[] = [];
    k.on('isolate:ready', (e) => ready.push(e.id));
    const { spawn, text } = visual(k);
    spawn('V', 'mf:rsbuild/Hello.isolate', 'p');
    await until(() => text('V') !== undefined || crashes.length > 0);
    k.spawn({ id: 'H', src: 'mf:rsbuild/Styled.isolate', pool: 'p' });
    await until(() => crashes.length > 0 || ready.includes('H'));
    // The headless member alone: the member in a surface keeps running.
    expect(crashes.map((e) => [e.id, e.pool])).toEqual([['H', 'p']]);
    expect(crashes[0]?.message).toContain('could not load ./Styled.isolate');
    expect(crashes[0]?.message).toContain('document.getElementsByTagName is not a function');
  });

  it('applies CSS the Rsbuild remote imports as a string and passes to ctx.styles', async () => {
    const k = kernel();
    const crashes: string[] = [];
    k.on('isolate:crash', (e) => crashes.push(e.message));
    const { spawn, shown } = visual(k);
    spawn('I', 'mf:rsbuild/Inline.isolate');
    // static.css sets `rebeccapurple`.
    await until(() => colorOf('static') === 'rgb(102, 51, 153)' || crashes.length > 0);
    expect(crashes).toEqual([]);
    expect(shown('I', 'static')).toBe('inline');
    expect(colorOf('static')).toBe('rgb(102, 51, 153)');
  });

  it('names a later remote, and says that no build lists what a hand-written one shares', async () => {
    const { spawn, text, warnings } = visual(kernel(`${loader}#probe=1.1.0`));
    spawn('F', 'mf:fake/Hello.isolate', 'p');
    await until(() => text('F') !== undefined);
    spawn('V', 'mf:vite/Hello.isolate', 'p');
    await until(() => text('V') !== undefined);
    expect(warnings('V')).toBe(
      [
        `mf: the loader doesn't provide "fake-only", shared by a remote; add it to defineMfLoader's shared`,
        DIFFERS('vite', '1.0.0', '1.1.0'),
      ].join('\n'),
    );
  });

  it("names a remote whose loaded code doesn't import the module it shares", async () => {
    const { spawn, shown, text, warnings } = visual(kernel(`${loader}#probe=0.9.0`));
    spawn('L', 'mf:vite/Lazy.isolate', 'p');
    await until(() => shown('L', 'lazy') !== undefined);
    // Lazy.isolate can't show the messages, so another isolate in its worker does.
    spawn('F', 'mf:vite/Hello.isolate', 'p');
    await until(() => text('F') !== undefined);
    expect(warnings('F')).toBe(DIFFERS('vite', '1.0.0', '0.9.0'));
  });

  it("says the same of a remote that imports the module later, and takes the loader's copy", async () => {
    const { spawn, shown, text, warnings } = visual(kernel(`${loader}#probe=4.0.0`));
    spawn('A', 'mf:rsbuildVersion/Late.isolate', 'p');
    await until(() => shown('A', 'late') !== undefined);
    spawn('B', 'mf:rsbuildVersion/Hello.isolate', 'p');
    await until(() => text('B') !== undefined);
    expect(shown('A', 'late')).toBe('loader');
    // Printed when `Late.isolate` had loaded, before it imported the probe.
    expect(warnings('B')).toBe(DIFFERS('rsbuildVersion', '3.0.0', '4.0.0'));
  });

  it("names a singleton that uses the loader's copy, already loaded and older than its own", async () => {
    const { spawn, text, warnings } = visual(kernel(`${loader}#probe=1.0.0`));
    spawn('A', 'mf:rsbuild/Hello.isolate', 'p');
    await until(() => text('A') !== undefined);
    spawn('B', 'mf:rsbuildVersion/Hello.isolate', 'p');
    await until(() => text('B') !== undefined);
    expect(text('B')).toBe('rsbuildVersion|probe=loader');
    expect(warnings('B')).toBe(DIFFERS('rsbuildVersion', '3.0.0', '1.0.0'));
  });

  it('says "a remote" for one built without a federation runtime', async () => {
    const { spawn, warnings } = visual(kernel(`${loader}#probe=2.0.0`));
    spawn('A', 'mf:plain/Hello.isolate');
    await until(() => warnings('A') !== undefined);
    expect(warnings('A')).toBe(
      'mf: the loader provides "iso-fixture-probe" 2.0.0, but a remote shares 0.1.0',
    );
  });

  it("says the same when the loader's copy failed to load", async () => {
    const { spawn, text, warnings } = visual(kernel(`${loader}#probe=1.1.0&gone`));
    spawn('A', 'mf:vite/Hello.isolate');
    await until(() => text('A') !== undefined);
    expect(text('A')).toBe('vite|probe=own');
    expect(warnings('A')).toBe(DIFFERS('vite', '1.0.0', '1.1.0'));
  });

  // The loader's copy fails the first time. After a Vite remote fell back to its
  // own, another remote's request loads it; after an Rsbuild remote's import
  // failed, the runtime keeps the failure.
  it.each([
    ['vite/Hello', 'loader'],
    ['rsbuildVersion/Late', 'failed'],
  ])("after the loader's copy failed for %s, a later import ends as %s", async (first, late) => {
    const { spawn, shown, text } = visual(kernel(`${loader}#probe=4.0.0&gone`));
    spawn('A', `mf:${first}.isolate`, 'p');
    await until(() => (text('A') ?? shown('A', 'late')) !== undefined);
    expect(text('A') ?? shown('A', 'late')).toBe(
      first === 'vite/Hello' ? 'vite|probe=own' : 'failed',
    );
    spawn('B', 'mf:rsbuildVersion/Late.isolate', 'p');
    await until(() => shown('B', 'late') !== undefined);
    expect(shown('B', 'late')).toBe(late);
  });

  // In each pair the second remote has the first one's build name. The first
  // takes the loader's copy, 3.0.0 as its own; the second brings 1.0.0.
  it.each([
    ['viteVersion', 'viteTwin', 'loader'],
    ['rsbuildVersion', 'rsbuildTwin', 'own'],
  ])('gives what %s and %s share under the one name they were built with', async (a, b, uses) => {
    const { spawn, text, warnings } = visual(kernel(`${loader}#probe=3.0.0`));
    spawn('A', `mf:${a}/Hello.isolate`, 'p');
    await until(() => text('A') !== undefined);
    spawn('B', `mf:${b}/Hello.isolate`, 'p');
    await until(() => text('B') !== undefined);
    expect([text('A'), text('B'), warnings('B')]).toEqual([
      `${a}|probe=loader`,
      `${b}|probe=${uses}`,
      DIFFERS(a, '1.0.0', '3.0.0'),
    ]);
  });

  // The outer remote keeps its own copy, 1.0.0, and the one it loads, which
  // brings 3.0.0, takes the loader's.
  it.each(['viteOuter', 'rsbuildOuter', 'viteOuterLate', 'rsbuildOuterLate'])(
    'names %s and the remote it loads, each with its own version',
    async (name) => {
      const { spawn, text, warnings } = visual(kernel(`${loader}#probe=4.0.0`));
      spawn('A', `mf:${name}/Outer.isolate`);
      await until(() => text('A') !== undefined);
      expect(text('A')).toBe(`${name}|probe=own`);
      // The two runtimes can start in either order.
      const [start, clauses = ''] = (warnings('A') ?? '').split(', but ');
      expect(start).toBe('mf: the loader provides "iso-fixture-probe" 4.0.0');
      expect(new Set(clauses.split(', '))).toEqual(
        new Set(['"rsbuildVersionRemote" shares 3.0.0', `"${name}Remote" shares 1.0.0`]),
      );
    },
  );

  it.each(['viteOuterLate', 'rsbuildOuterLate'])(
    'names the remote that %s loads later, for the version that one shares',
    async (name) => {
      const { spawn, text, warnings } = visual(kernel(`${loader}#probe=1.0.0`));
      spawn('A', `mf:${name}/Hello.isolate`, 'p');
      await until(() => text('A') !== undefined);
      spawn('B', `mf:${name}/Outer.isolate`, 'p');
      await until(() => text('B') !== undefined);
      expect(warnings('B')).toBe(DIFFERS('rsbuildVersion', '3.0.0', '1.0.0'));
    },
  );

  // Two remotes in one pool, one after the other. The `Version` remotes bring
  // 3.0.0 and the others 1.0.0. `first` is the first remote's own copy. The
  // remotes' runtimes choose, so a bump that changes a row fails here, and the
  // guide's "When a copy is already loaded" with it.
  it.each([
    // Equal versions: every remote uses the loader's copy.
    ['1.0.0', 'vite', 'rsbuild', 'loader'],
    ['1.0.0', 'rsbuild', 'vite', 'loader'],
    // The loader's copy is loaded: a later singleton uses it, though it's older.
    ['1.0.0', 'vite', 'viteVersion', 'loader'],
    ['1.0.0', 'rsbuild', 'rsbuildVersion', 'loader'],
    ['2.0.0', 'vite', 'viteVersion', 'loader'],
    ['2.0.0', 'rsbuild', 'rsbuildVersion', 'loader'],
    // A singleton's own copy is loaded: a later singleton uses that one, not
    // the loader's, though the loader's is equal or newer than its own.
    ['1.0.0', 'viteVersion', 'vite', 'first'],
    ['1.0.0', 'rsbuildVersion', 'rsbuild', 'first'],
    ['2.0.0', 'viteVersion', 'vite', 'first'],
    ['2.0.0', 'rsbuildVersion', 'rsbuild', 'first'],
    // It does so though its own is newer, except an Rsbuild remote after a Vite one.
    ['0.9.0', 'vite', 'viteVersion', 'first'],
    ['0.9.0', 'rsbuild', 'rsbuildVersion', 'first'],
    ['0.9.0', 'rsbuild', 'viteVersion', 'first'],
    ['0.9.0', 'vite', 'rsbuildVersion', 'own'],
    // Not a singleton: its range, the versions and both bundlers decide.
    ['2.0.0', 'vite', 'viteNs', 'loader'],
    ['2.0.0', 'viteVersion', 'viteNs', 'first'],
    ['2.0.0', 'rsbuild', 'viteNs', 'own'],
    ['2.0.0', 'rsbuildVersion', 'viteNs', 'own'],
    ['1.0.0', 'rsbuildVersion', 'viteNs', 'loader'],
    ['2.0.0', 'vite', 'rsbuildNs', 'own'],
    ['2.0.0', 'rsbuildVersion', 'rsbuildNs', 'own'],
    // After one that isn't a singleton kept its own, versions decide.
    ['0.9.0', 'viteNs', 'vite', 'first'],
    ['2.0.0', 'viteNs', 'vite', 'loader'],
    ['2.0.0', 'viteNs', 'viteVersion', 'own'],
  ])('with the loader at %s and %s loaded, %s uses the %s copy', async (mine, a, b, uses) => {
    const { spawn, shown, text } = visual(kernel(`${loader}#probe=${mine}`));
    spawn('A', `mf:${a}/Hello.isolate`, 'p');
    await until(() => text('A') !== undefined);
    spawn('B', `mf:${b}/Hello.isolate`, 'p');
    await until(() => text('B') !== undefined);
    const got = text('B') === `${b}|probe=loader` ? 'loader' : undefined;
    expect(got ?? (shown('B', 'copy') === shown('A', 'copy') ? 'first' : 'own')).toBe(uses);
  });

  it('names remotes that load at the same moment, whichever copy each uses', async () => {
    const { spawn, text, warnings } = visual(kernel(`${loader}#probe=2.0.0`));
    spawn('A', 'mf:rsbuildNs/Hello.isolate', 'p');
    spawn('B', 'mf:rsbuild/Hello.isolate', 'p');
    await until(() => text('A') !== undefined && text('B') !== undefined);
    // One keeps its own copy and the other takes the loader's.
    expect([text('A'), text('B')]).toEqual(['rsbuildNs|probe=own', 'rsbuild|probe=loader']);
    // It prints when the first load ends, and the other build may not have run by then.
    expect(warnings('B')).toMatch(
      /^mf: the loader provides "iso-fixture-probe" 2\.0\.0, but "rsbuild(Ns)?Remote" shares 1\.0\.0(, "rsbuild(Ns)?Remote" shares 1\.0\.0)?$/,
    );
  });

  // The Vite fixture's probe is linked from outside `node_modules` and shared
  // with its subpaths, one of the builds the guide's "How many copies a worker
  // holds" lists. A plugin bump that changes this fails here.
  it.each([
    ['vite', 2],
    ['rsbuild', 1],
  ])("runs %s's build with %i copies at equal versions, and says nothing", async (name, runs) => {
    const { spawn, shown, text, warnings } = visual(kernel(`${loader}#probe=1.0.0`));
    spawn('A', `mf:${name}/Hello.isolate`);
    await until(() => text('A') !== undefined);
    expect({ shown: text('A'), runs: shown('A', 'runs'), said: warnings('A') }).toEqual({
      shown: `${name}|probe=loader`,
      runs: String(runs),
      said: '',
    });
  });

  // When the loader doesn't provide the module, the remotes' runtimes decide:
  // a later remote uses the copy that's there, or its own.
  it.each([
    ['vite', 'rsbuildVersion', 'its own'],
    ['rsbuild', 'rsbuildVersion', "the first one's"],
  ])(
    'gives %s its own copy of a module the loader does not provide, and %s, loaded next, %s',
    async (first, later, copy) => {
      const { spawn, shown, text, warnings } = visual(kernel(`${loader}#none`));
      spawn('A', `mf:${first}/Hello.isolate`, 'p');
      await until(() => text('A') !== undefined);
      spawn('B', `mf:${later}/Hello.isolate`, 'p');
      await until(() => text('B') !== undefined);
      expect([text('A'), text('B')]).toEqual([`${first}|probe=own`, `${later}|probe=own`]);
      expect(shown('B', 'copy') === shown('A', 'copy') ? "the first one's" : 'its own').toBe(copy);
      expect(warnings('B')).toBe(
        `mf: the loader doesn't provide "iso-fixture-probe", shared by "${first}Remote"; add it to defineMfLoader's shared`,
      );
    },
  );

  // With `import: false` a build has a version to ask for and no copy to bring.
  // Vite lists it all the same, in the runtime's list and in the share scope.
  it.each(['viteNone', 'rsbuildNone'])(
    'says nothing about %s, which asks for 3.0.0 and brings no copy',
    async (name) => {
      const { spawn, text, warnings } = visual(kernel());
      spawn('A', `mf:${name}/Hello.isolate`);
      await until(() => text('A') !== undefined);
      expect({ shown: text('A'), said: warnings('A') }).toEqual({
        shown: `${name}|probe=loader`,
        said: '',
      });
    },
  );

  it('says nothing when a remote brings the version the loader provides', async () => {
    const { spawn, text, warnings } = visual(kernel());
    spawn('A', 'mf:rsbuild/Hello.isolate');
    await until(() => text('A') !== undefined);
    expect(warnings('A')).toBe('');
  });

  it('refuses a var entry, naming the remote and saying how to build it', async () => {
    const message = await crashOf('mf:legacy/Hello.isolate');
    expect(message).toContain('Could not load mf:legacy/Hello.isolate through the "mf" scheme');
    expect(message).toContain(`remote "legacy" (${built('rsbuildVar')}) isn't an ES module entry`);
    expect(message).toContain("library: { type: 'module' }");
  });

  it('names the remote, the expose and the entry when a load fails', async () => {
    expect(await crashOf('mf:vite/Nope')).toContain(
      `could not load ./Nope from remote "vite" (${built('vite')})`,
    );
    expect(await crashOf('mf:nobody/X')).toContain(
      'no remote named "nobody" (known: fake, plain, vite, rsbuild, viteNs, rsbuildNs, viteVersion, rsbuildVersion, viteOuter, rsbuildOuter, viteOuterLate, rsbuildOuterLate, viteTwin, rsbuildTwin, viteNone, rsbuildNone, legacy)',
    );
  });
});
