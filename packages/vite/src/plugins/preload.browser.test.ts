/// <reference lib="dom" />
// Lazy `import()`s in isolates built inside a Vite app (#634). Vite's preload
// helper, which a build adds to every chunk with a lazy import of a chunk
// that has imports or CSS of its own, works on the page's `document`; an
// isolate's worker has the DOM subset's `document`, or none when headless.
// The isolates are built by the project's global setup
// (src/__fixtures__/preload/build.ts) and served from their own origin.
import { createKernel, type Kernel, type KernelEvents } from '@isoloop/host';
import { mfSource } from '@isoloop/federation';
import { afterEach, beforeAll, describe, expect, inject, it } from 'vitest';
import { CHANNEL, type Report } from '../__fixtures__/preload/app/report';

const bootstrap = `${new URL('../../../runtime/src/bootstrap.ts', import.meta.url).href}?worker_file&type=module`;
const app = inject('preloadApp');
// Served by Vitest, as a remote's entry would be by its own server.
const remoteEntry = new URL('../__fixtures__/preload/fake-remote.ts', import.meta.url).href;

const isolates: Record<string, string> = {};
beforeAll(async () => {
  const manifest: unknown = await (await fetch(new URL('isoloop-manifest.json', app))).json();
  const list: unknown =
    typeof manifest === 'object' && manifest !== null
      ? Reflect.get(manifest, 'isolates')
      : undefined;
  for (const [name, file] of Object.entries(list ?? {}))
    if (typeof file === 'string') isolates[name] = new URL(file, app).href;
});

const kernels: Kernel[] = [];
afterEach(async () => {
  await Promise.all(kernels.splice(0).map((k) => k.destroy()));
  document.body.replaceChildren();
});

function kernel(): Kernel {
  const k = createKernel({
    workers: { isolateBootstrap: bootstrap },
    supervisor: { strategy: 'never' },
    sources: {
      mf: mfSource({ loader: src('mf-loader'), remotes: { fake: { entry: remoteEntry } } }),
    },
  });
  kernels.push(k);
  return k;
}

function src(name: string): string {
  const url = isolates[name];
  if (url === undefined) throw new Error(`the build has no isolate ${name}`);
  return url;
}

/**
 * Spawns an isolate and resolves with its report, or with its crash. A lazy
 * import that never settles (a stylesheet waiting for a `load` event that a
 * worker never fires) ends in the timeout, as a report that names it.
 */
function run(
  id: string,
  manifest: { src: string; surface?: HTMLElement; config?: unknown },
): Promise<Report> {
  const k = kernel();
  const channel = new BroadcastChannel(CHANNEL);
  return new Promise<Report>((resolve) => {
    const done = (r: Report): void => {
      clearTimeout(timer);
      channel.close();
      resolve(r);
    };
    const timer = setTimeout(() => {
      done({ id, ok: false, text: 'no report within 10 s', document: '?' });
    }, 10_000);
    channel.addEventListener('message', (e: MessageEvent<Report>) => {
      if (e.data.id === id) done(e.data);
    });
    k.on('isolate:crash', (e: KernelEvents['isolate:crash']) => {
      done({ id, ok: false, text: `crash: ${e.message}`, document: '?' });
    });
    k.spawn({ id, ...manifest });
  });
}

function surface(): HTMLElement {
  const el = document.createElement('section');
  document.body.append(el);
  return el;
}

/** What the isolate rendered into its surface. */
const shown = (el: HTMLElement): string | undefined =>
  el.querySelector('iso-surface')?.shadowRoot?.querySelector('.out')?.textContent ?? undefined;

describe('lazy imports in isolates built by @isoloop/vite', () => {
  it('a visual isolate imports a chunk that has imports of its own', async () => {
    const root = surface();
    const report = await run('imports', { src: src('imports'), surface: root });
    expect(report).toEqual({ id: 'imports', ok: true, text: 'sum=42', document: 'object' });
    await expect.poll(() => shown(root)).toBe('sum=42');
  });

  it('a visual isolate imports a chunk that has CSS, and styles itself with ctx.styles', async () => {
    const root = surface();
    const report = await run('styled', { src: src('styled'), surface: root });
    expect(report).toEqual({ id: 'styled', ok: true, text: 'styled', document: 'object' });
    await expect.poll(() => shown(root)).toBe('styled');
    // The stylesheet the isolate passed to ctx.styles, from a `?inline` import.
    const out = root.querySelector('iso-surface')?.shadowRoot?.querySelector('.out');
    expect(out && getComputedStyle(out).color).toBe('rgb(1, 2, 3)');
  });

  it('a visual isolate that imports CSS directly runs, and the CSS gives no styles', async () => {
    const root = surface();
    const report = await run('static-css', { src: src('static-css'), surface: root });
    expect(report).toEqual({ id: 'static-css', ok: true, text: 'static-css', document: 'object' });
    await expect.poll(() => shown(root)).toBe('static-css');
    const out = root.querySelector('iso-surface')?.shadowRoot?.querySelector('.out');
    expect(out && getComputedStyle(out).color).not.toBe('rgb(4, 5, 6)');
  });

  it('a headless isolate imports the same chunks', async () => {
    const report = await run('headless', { src: src('headless') });
    expect(report).toEqual({
      id: 'headless',
      ok: true,
      text: 'sum=42|twice=80|styled',
      document: 'undefined',
    });
  });

  it("the module federation guide's loader entry gives a remote Preact, its hooks and its JSX runtime", async () => {
    const root = surface();
    const report = await run('mf', { src: 'mf:fake/App.isolate', surface: root });
    const text = 'preact,preact/hooks,preact/jsx-runtime';
    expect(report).toEqual({ id: 'mf', ok: true, text, document: 'object' });
    await expect.poll(() => shown(root)).toBe(text);
  });

  it('a headless isolate loads a remote with createRemoteLoader, sharing Preact', async () => {
    const report = await run('remote', { src: src('remote'), config: { entry: remoteEntry } });
    expect(report).toEqual({
      id: 'remote',
      ok: true,
      text: 'preact,preact/hooks',
      document: 'undefined',
    });
  });
});
