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
import { CHANNEL, type Report, type SameServerResult } from '../__fixtures__/preload/app/report';

const bootstrap = `${new URL('../../../runtime/src/bootstrap.ts', import.meta.url).href}?worker_file&type=module`;
const app = inject('preloadApp');
const dev = inject('preloadDev');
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

/** Opens the dev server's page for `query` and resolves with what it posts. */
async function onDevPage(query: string): Promise<SameServerResult> {
  const frame = document.createElement('iframe');
  frame.src = new URL(`same-server.html?${query}`, dev).href;
  try {
    return await new Promise<SameServerResult>((resolve) => {
      window.addEventListener('message', function listen(e: MessageEvent<SameServerResult>) {
        if (e.source !== frame.contentWindow) return;
        window.removeEventListener('message', listen);
        resolve(e.data);
      });
      document.body.append(frame);
    });
  } finally {
    frame.remove();
  }
}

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

  it('a visual isolate styles itself with ctx.styles from a ?inline import', async () => {
    const root = surface();
    const report = await run('inline-css', { src: src('inline-css'), surface: root });
    expect(report).toEqual({ id: 'inline-css', ok: true, text: 'inline-css', document: 'object' });
    await expect.poll(() => shown(root)).toBe('inline-css');
    const out = root.querySelector('iso-surface')?.shadowRoot?.querySelector('.out');
    expect(out && getComputedStyle(out).color).toBe('rgb(4, 5, 6)');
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

// Under `vite dev`, an isolate's CSS import goes through Vite's dev client,
// which needs the page's `document`. Here the page is Vitest's and the
// isolates come from another dev server, as a remote's do, so the client
// first runs inside the isolate, after the DOM subset is in place.
describe('CSS imports in isolates from another Vite dev server', () => {
  it('a visual isolate that imports CSS fails to load', async () => {
    const report = await run('static-css', {
      src: new URL('iso/static-css.ts', dev).href,
      surface: surface(),
    });
    expect(report.ok).toBe(false);
    expect(report.text).toContain('querySelector: "meta[property=csp-nonce]"');
  });

  it("a headless isolate's lazy import of a chunk with CSS fails", async () => {
    const report = await run('headless', { src: new URL('iso/headless.ts', dev).href });
    expect(report.ok).toBe(false);
    expect(report.text).toMatch(/document/);
  });

  it('a visual isolate styles itself with ctx.styles from a ?inline import', async () => {
    const root = surface();
    const report = await run('inline-css', {
      src: new URL('iso/inline-css.ts', dev).href,
      surface: root,
    });
    expect(report).toEqual({ id: 'inline-css', ok: true, text: 'inline-css', document: 'object' });
    await expect.poll(() => shown(root)).toBe('inline-css');
    const out = root.querySelector('iso-surface')?.shadowRoot?.querySelector('.out');
    expect(out && getComputedStyle(out).color).toBe('rgb(4, 5, 6)');
  });
});

// The same isolates with the page on the dev server that serves them (#656),
// in an iframe, since Vitest's page is on Vitest's server. The page takes the
// isolate bootstrap from `virtual:isoloop/workers`, so that server serves it
// too, and Vite rewrites the bootstrap's `import(url)` with a helper from its
// dev client. The client therefore runs in the worker before the DOM subset
// is in place. A stylesheet import later reaches that same client, which adds
// a `<style>` to the subset's document, where it styles nothing. A second
// stylesheet in the same turn goes after the first with
// `insertAdjacentElement`, which the subset doesn't have.
describe("CSS imports in isolates from the page's own Vite dev server", () => {
  it('a visual isolate that imports CSS loads, and the CSS gives no styles', async () => {
    const result = await onDevPage('iso=static-css&surface');
    expect(result).toMatchObject({ id: 'static-css', ok: true, text: 'static-css' });
    expect(result.color).not.toBeNull();
    expect(result.color).not.toBe('rgb(4, 5, 6)');
  }, 20_000);

  it('a visual isolate that imports two stylesheets fails to load', async () => {
    const result = await onDevPage('iso=two-css&surface');
    expect(result.ok).toBe(false);
    expect(result.text).toContain('crash: Could not import');
    expect(result.text).toContain('insertAdjacentElement');
  }, 20_000);

  it("a headless isolate's lazy import of a chunk with CSS fails", async () => {
    const result = await onDevPage('iso=headless');
    expect(result.ok).toBe(false);
    expect(result.text).toMatch(/document/);
  }, 20_000);

  it('a visual isolate styles itself with ctx.styles from a ?inline import', async () => {
    const result = await onDevPage('iso=inline-css&surface');
    expect(result).toMatchObject({ id: 'inline-css', ok: true, color: 'rgb(4, 5, 6)' });
  }, 20_000);
});
