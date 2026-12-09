import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildApp } from '../__fixtures__/preload/build';
import { guardPreload, preloadPlugin } from './preload';

// #634: Vite's preload helper imports directly in a worker. The browser suite
// (preload.browser.test.ts) runs the built isolates; these check the
// build it runs against, and the patch itself.

const GUARD = 'typeof WorkerGlobalScope !== "undefined"';
const LINE = 'var __vitePreload = function preload(baseModule, deps, importerUrl) {';

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

/** Builds the fixture app and reads its chunks and stylesheets, by file name. */
async function chunks(minify = false): Promise<Map<string, string>> {
  const out = await mkdtemp(join(tmpdir(), 'isoloop-vite-preload-'));
  dirs.push(out);
  await buildApp(out, minify);
  const assets = join(out, 'assets');
  const files = (await readdir(assets)).filter((f) => /\.(js|css)$/.test(f));
  return new Map(
    await Promise.all(
      files.map(async (f) => [f, await readFile(join(assets, f), 'utf8')] as const),
    ),
  );
}

const count = (s: string, part: string) => s.split(part).length - 1;

describe('guardPreload', () => {
  it('imports directly in a worker, at the end of the helper line', () => {
    const code = `${LINE}\n\tlet promise = Promise.resolve();\n`;
    expect(guardPreload(code)).toBe(
      `${LINE}if (${GUARD}) return baseModule();\n\tlet promise = Promise.resolve();\n`,
    );
  });

  it('patches a renamed copy, and leaves code without the helper alone', () => {
    expect(guardPreload('var __vitePreload$1 = function preload(m, d) {')).toBe(
      `var __vitePreload$1 = function preload(m, d) {if (${GUARD}) return m();`,
    );
    expect(guardPreload('function preload(a, b) { return a(); }')).toBeNull();
  });

  it("warns about a chunk whose helper it can't patch", () => {
    const warnings: string[] = [];
    const hook: unknown = Reflect.get(preloadPlugin(), 'renderChunk');
    if (typeof hook !== 'function') throw new Error('no renderChunk');
    const changed = 'const p = (load) => document.querySelector("meta[property=csp-nonce]");';
    const result: unknown = Reflect.apply(hook, { warn: (m: string) => warnings.push(m) }, [
      changed,
      { fileName: 'assets/x.js' },
    ]);
    expect(result).toBeNull();
    expect(warnings).toEqual([expect.stringContaining('assets/x.js')]);
  });
});

describe('the fixture app build', () => {
  it('gives each lazy import in the isolates dependencies to preload, so the helper does work', async () => {
    const code = await chunks();
    // Each call names the lazy chunk and what it imports: two files or more.
    const calls = [...code.values()].flatMap((src) =>
      Array.from(src.matchAll(/__vite__mapDeps\(\[([^\]]*)\]\)/g)),
    );
    // imports: sum; styled: styled; headless: sum, twice, styled; the loader
    // entry: Preact's hooks and JSX runtime, which import Preact; the remote
    // isolate: Preact's hooks. (A lazy import of Preact itself has none.)
    expect(calls).toHaveLength(8);
    for (const [, deps] of calls) expect((deps ?? '').split(',').length).toBeGreaterThanOrEqual(2);
  });

  it('adds the guard once to each copy of the helper, which keeps its page path', async () => {
    const code = await chunks();
    const helpers = [...code.values()].filter((src) => src.includes('meta[property=csp-nonce]'));
    expect(helpers.length).toBeGreaterThan(0);
    for (const src of helpers) expect(count(src, GUARD)).toBe(1);
  });

  it("emits an isolate's own stylesheet, and nothing in the isolate loads it", async () => {
    const code = await chunks();
    const sheet = [...code].find(([f, src]) => f.endsWith('.css') && src.includes('rgb(4, 5, 6)'));
    expect(sheet).toBeDefined();
    const isolate = [...code].find(([f]) => f.startsWith('static-css-') && f.endsWith('.js'));
    expect(isolate).toBeDefined();
    expect(isolate?.[1]).not.toContain(sheet?.[0] ?? '.css');
    expect(isolate?.[1]).not.toContain('.css');
  });

  it('adds it in a minified build too', async () => {
    const code = await chunks(true);
    const helpers = [...code.values()].filter((src) => src.includes('meta[property=csp-nonce]'));
    expect(helpers.length).toBeGreaterThan(0);
    for (const src of helpers) expect(count(src, 'typeof WorkerGlobalScope')).toBe(1);
  });
});
