import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  budgetFor,
  buildChunks,
  eagerChunks,
  WATCH_MARKER,
  entriesOf,
  measure,
  overBudget,
  stubbed,
  undeclaredScripts,
  type Measured,
} from './bundle-size.ts';

const root = join(import.meta.dirname, '../..');

describe('the bundle guard', () => {
  it('sets a budget at the size plus 5%, rounded up to the next 0.5 KB', () => {
    expect(budgetFor(0)).toBe(0);
    expect(budgetFor(92)).toBe(512);
    expect(budgetFor(1332)).toBe(1536);
    expect(budgetFor(67_396)).toBe(71_168);
  });

  it('fails a size over its budget, and one with no budget', () => {
    const measured: Measured = new Map([
      ['app:host page', { min: 70_000, gzip: 24_000 }],
      ['import-time:@isoloop/host', { min: 600, gzip: 300 }],
      ['script:@isoloop/bus/worker', { min: 100, gzip: 80 }],
    ]);
    const problems = overBudget(measured, {
      'app:host page': 70_656,
      'import-time:@isoloop/host': 512,
    });
    expect(problems.map((p) => p.item)).toEqual([
      'import-time:@isoloop/host',
      'script:@isoloop/bus/worker',
    ]);
    expect(problems[0]?.message).toContain('600 B minified is over its budget of 512 B');
    expect(problems[1]?.message).toContain('has no budget');
  });

  it('fails a script its package.json leaves out of sideEffects', () => {
    const manifest = {
      name: '@x/bus',
      sideEffects: false,
      exports: {
        '.': {
          '@isoloop/source': './src/index.ts',
          types: './dist/index.d.ts',
          import: './dist/index.js',
        },
        './worker': { '@isoloop/source': './src/worker.ts', import: './dist/bus-worker.js' },
      },
    };
    const entries = entriesOf('packages/bus', manifest);
    expect(entries.map((e) => [e.spec, e.typed])).toEqual([
      ['@x/bus', true],
      ['@x/bus/worker', false],
    ]);
    expect(undeclaredScripts(entries, manifest).map((p) => p.message)).toEqual([
      expect.stringContaining('sideEffects must name ./src/worker.ts'),
      expect.stringContaining('sideEffects must name ./dist/bus-worker.js'),
    ]);
    const declared = { ...manifest, sideEffects: ['./src/worker.ts', './dist/bus-worker.js'] };
    expect(undeclaredScripts(entries, declared)).toEqual([]);
  });

  it('measures a planted top-level side effect, which `sideEffects: false` would hide', async () => {
    const pure = {
      entry: "import 'lib';",
      lib: 'export const a = 1;\nexport const b = () => a;\n',
    };
    const planted = {
      ...pure,
      lib: `${pure.lib}customElements.define('x-y', class extends HTMLElement {});\n`,
    };
    const opts = { input: 'entry', sideEffects: true } as const;
    expect((await measure(root, { ...opts, modules: pure })).min).toBe(0);
    expect((await measure(root, { ...opts, modules: planted })).min).toBeGreaterThan(0);
  });

  it('catches a script measured as a tree-shaken stub', async () => {
    const lib = { lib: 'export default { run: () => [1, 2, 3].map((n) => n * 2) };\n' };
    const asEntry = await measure(root, { input: 'lib', modules: lib });
    const used = await measure(root, {
      input: 'entry',
      modules: { ...lib, entry: "import x from 'lib'; console.log(x);" },
    });
    expect(used.min).toBeGreaterThan(asEntry.min);
    const file = new Map([['script:x', 100_000]]);
    expect(stubbed(new Map([['script:x', { min: 13_414, gzip: 5_000 }]]), file)).toHaveLength(1);
    expect(stubbed(new Map([['script:x', { min: 70_000, gzip: 24_000 }]]), file)).toEqual([]);
  });

  it('splits a dynamic import into a chunk the page loads later, and finds the marker in it', async () => {
    const modules = {
      entry: "import { run } from 'lib'; run(() => import('lazy'));",
      lib: 'export const run = (f) => f();',
      lazy: "export const m = 'unwatch'; console.log(m);",
    };
    const chunks = await buildChunks(root, { input: 'entry', modules });
    const eager = eagerChunks(chunks);
    expect(chunks.length).toBeGreaterThan(eager.length);
    expect(eager.some((c) => WATCH_MARKER.test(c.code))).toBe(false);
    expect(chunks.some((c) => WATCH_MARKER.test(c.code))).toBe(true);
  });
});
