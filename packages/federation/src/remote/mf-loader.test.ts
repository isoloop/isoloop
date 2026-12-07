// The `mf` scheme end to end (ADR 0027, points 5 to 7): a kernel with
// `mfSource`, isolates whose `src` is `mf:<remote>/<expose>`, loaded in their
// workers through the test loader entry (src/__fixtures__/mf-loader.ts), on
// all three engines.
import { createKernel, type Kernel, type KernelEvents } from '@isoloop/host';
import { afterEach, describe, expect, inject, it, vi } from 'vitest';
import { mfSource } from '../index';

const bootstrap = `${new URL('../../../runtime/src/bootstrap.ts', import.meta.url).href}?worker_file&type=module`;
const loader = new URL('../__fixtures__/mf-loader.ts', import.meta.url).href;
const fake = new URL('../__fixtures__/fake-remote.ts', import.meta.url).href;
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
          vite: { entry: built('vite') },
          rsbuild: { entry: built('rsbuild') },
          versioned: { entry: built('rsbuildVersion') },
          legacy: { entry: built('rsbuildVar') },
        },
      }),
    },
  });
  kernels.push(k);
  return k;
}

const OLDER = (v: string) =>
  `it uses its own copy, since the loader's ${v} is older than its own, so this worker holds two`;
const NEWER = (v: string) =>
  `it uses the loader's ${v}, which is newer than its own, whatever range its build asks for`;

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
  return { spawn, text, warnings, sub, subWarnings, nover, noverWarnings };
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
    ['vite', '0.9.0', 'own', OLDER('0.9.0')],
    ['vite', '1.1.0', 'loader', NEWER('1.1.0')],
    ['rsbuild', '0.9.0', 'own', OLDER('0.9.0')],
    ['rsbuild', '1.1.0', 'loader', NEWER('1.1.0')],
    // Above the remote's `requiredVersion` range (^1.0.0): both runtimes still
    // give the remote the loader's copy, since the module is a singleton, and
    // the loader says so.
    ['vite', '2.0.0', 'loader', NEWER('2.0.0')],
    ['rsbuild', '2.0.0', 'loader', NEWER('2.0.0')],
  ])(
    'the %s remote, with the loader at %s, uses the %s copy and says so',
    async (remote, mine, copy, uses) => {
      const k = kernel(`${loader}#probe=${mine}`);
      const crashes: string[] = [];
      k.on('isolate:crash', (e) => crashes.push(e.message));
      const { spawn, text, warnings } = visual(k);
      spawn('A', `mf:${remote}/Hello.isolate`);
      await until(() => text('A') !== undefined || crashes.length > 0);
      expect(crashes).toEqual([]);
      expect({ shown: text('A'), said: warnings('A') }).toEqual({
        shown: `${remote}|probe=${copy}`,
        said: `mf: remote "${remote}" brought "iso-fixture-probe" 1.0.0, and the loader provides ${mine}; ${uses}`,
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
        said: `mf: remote "${remote}" brought "iso-fixture-probe/sub" ${recorded}, and the loader provides 9.9.9; it uses the loader's 9.9.9, which is newer than its own, whatever range its build asks for`,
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
        said: `mf: remote "${remote}" brought "iso-fixture-probe/nover" ${recorded}, and the loader provides 9.9.9; ${NEWER('9.9.9')}`,
      });
    },
  );

  // An Rsbuild remote whose share config sets `version` to the root's.
  // Rsbuild honours it: without it the subpath records its own 0.5.0 (above).
  it('the Rsbuild remote with `version` set in its share config records that version', async () => {
    const { spawn, text, sub, subWarnings, noverWarnings } = visual(
      kernel(`${loader}#probe=1.0.0&sub=9.9.9`),
    );
    spawn('A', 'mf:versioned/Hello.isolate');
    await until(() => text('A') !== undefined);
    expect({ sub: sub('A'), said: subWarnings('A'), nover: noverWarnings('A') }).toEqual({
      sub: 'sub=loader',
      said: `mf: remote "versioned" brought "iso-fixture-probe/sub" 1.0.0, and the loader provides 9.9.9; ${NEWER('9.9.9')}`,
      nover: `mf: remote "versioned" brought "iso-fixture-probe/nover" 1.0.0, and the loader provides 9.9.9; ${NEWER('9.9.9')}`,
    });
  });

  it("doesn't claim a copy when an earlier remote already took the loader's", async () => {
    const { spawn, text, warnings } = visual(kernel(`${loader}#probe=1.1.0`));
    spawn('F', 'mf:fake/Hello.isolate', 'p');
    await until(() => text('F') !== undefined);
    spawn('V', 'mf:vite/Hello.isolate', 'p');
    await until(() => text('V') !== undefined);
    expect(warnings('V')).toContain(
      `mf: remote "vite" brought "iso-fixture-probe" 1.0.0, and the loader provides 1.1.0; it uses the loader's 1.1.0 if that meets its build's requiredVersion, else its own copy`,
    );
  });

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
      'no remote named "nobody" (known: fake, vite, rsbuild, versioned, legacy)',
    );
  });
});
