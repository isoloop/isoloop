import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { impurities } from './pure.ts';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true });
});

const PAGE = `import type { Plain } from './plain';
export const page = (): string => document.title;
export type Page = { plain: Plain; el: HTMLElement };
export type Shape = { n: number };
export default page;
`;

/** Checks `src/rules.ts` with the text given; `page.ts` uses the browser and isn't listed. */
function check(rules: string, more: Record<string, string> = {}): string[] {
  const root = mkdtempSync(join(tmpdir(), 'pure-'));
  dirs.push(root);
  const files: Record<string, string> = {
    'tsconfig.pure.json': JSON.stringify({
      compilerOptions: {
        target: 'es2022',
        module: 'esnext',
        moduleResolution: 'bundler',
        strict: true,
        verbatimModuleSyntax: true,
        noEmit: true,
        lib: ['ES2022'],
        types: [],
      },
      files: ['src/rules.ts', 'src/plain.ts'],
    }),
    'src/plain.ts': 'export type Plain = 1;\nexport const plain = (): Plain => 1;\n',
    'src/page.ts': PAGE,
    'src/index.ts':
      "export { plain, type Plain } from './plain';\nexport { page } from './page';\n",
    ...more,
    'src/rules.ts': rules,
  };
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), text);
  }
  return impurities(join(root, 'tsconfig.pure.json'), root).map(
    (p) => `${p.file}:${p.line} ${p.message}`,
  );
}

const PAGE_TAKEN =
  "src/rules.ts:1 takes the value `page` from src/page.ts, which isn't in the list";
const PAGE_LOADED = "src/rules.ts:1 loads src/page.ts, which isn't in the list";

describe('what a pure module may use', () => {
  it.each([
    ['setTimeout', 'setTimeout(() => {}, 1);'],
    ['performance', 'export const at = performance.now();'],
    ['MessageChannel', 'export const c = new MessageChannel();'],
    ['Worker', "export const w = new Worker('x');"],
    ['document', 'export const t = document.title;'],
  ])('fails on %s', (name, code) => {
    const found = check(code);
    expect(found).toHaveLength(1);
    expect(found[0]).toContain(`src/rules.ts:1 Cannot find name '${name}'`);
  });

  it('passes the supervisor, and every module the host lists', () => {
    const root = resolve(import.meta.dirname, '../..');
    expect(impurities(join(root, 'packages/host/tsconfig.pure.json'), root)).toEqual([]);
  });
});

describe('what a pure module may import', () => {
  it('takes a value from a listed file, through another file too', () => {
    expect(check("import { plain } from './plain';\nexport const a = plain();")).toEqual([]);
    expect(check("import { plain } from './index';\nexport const a = plain();")).toEqual([]);
  });

  it('takes types from anywhere', () => {
    expect(
      check("import type { Shape } from './page';\nexport const n = (s: Shape) => s.n;"),
    ).toEqual([]);
    expect(
      check("import { plain, type Plain } from './index';\nexport const p: Plain = plain();"),
    ).toEqual([]);
  });

  it.each([
    ['a named import', "import { page } from './page';\nexport const t = page();"],
    ['a renamed one', "import { page as p } from './page';\nexport const t = p();"],
    ['one through another file', "import { page } from './index';\nexport const t = page();"],
    ['a default import', "import page from './page';\nexport const t = page();"],
    ['an export passed on', "export { page } from './page';"],
  ])('fails on %s', (_, code) => {
    expect(check(code)).toEqual([PAGE_TAKEN]);
  });

  it.each([
    ['a namespace import', "import * as p from './page';\nexport const t = p.page();"],
    ['an import for its effects', "import './page';\nexport const t = 1;"],
    ['`export *`', "export * from './page';"],
    ['a dynamic import', "export const t = import('./page');"],
  ])('fails on %s', (_, code) => {
    expect(check(code)).toEqual([PAGE_LOADED]);
  });

  it('fails on a type error of its own, and on an import that leads nowhere', () => {
    expect(check("export const n: number = 'x';")).toHaveLength(1);
    expect(check("import { gone } from './gone';\nexport const n = gone;")).not.toEqual([]);
  });
});
