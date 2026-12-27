import { spawnSync } from 'node:child_process';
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

const config = (files: string[], options: object = {}): string =>
  JSON.stringify({
    compilerOptions: {
      target: 'es2022',
      module: 'esnext',
      moduleResolution: 'bundler',
      strict: true,
      verbatimModuleSyntax: true,
      noEmit: true,
      lib: ['ES2022'],
      types: [],
      ...options,
    },
    files,
  });

const MARK = 'Pure: listed in packages/host/tsconfig.pure.json';

/** A repo whose `packages/host` lists `rules.ts` and `plain.ts`; `page.ts` uses the browser. */
function repo(rules: string, more: Record<string, string> = {}): string {
  const root = mkdtempSync(join(tmpdir(), 'pure-'));
  dirs.push(root);
  const files: Record<string, string> = {
    'tsconfig.pure.json': config(['src/rules.ts', 'src/plain.ts']),
    'src/plain.ts': `export type Plain = 1;\nexport const plain = (): Plain => 1;\n// ${MARK}\n`,
    'src/page.ts': PAGE,
    'src/index.ts':
      "export { plain, type Plain } from './plain';\nexport { page } from './page';\n",
    'src/rules.ts': `${rules}\n// ${MARK}\n`,
    ...more,
  };
  for (const [name, text] of Object.entries(files)) {
    const path = join(root, 'packages/host', name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  }
  return root;
}

function check(rules: string, more: Record<string, string> = {}): string[] {
  const root = repo(rules, more);
  return impurities(join(root, 'packages/host/tsconfig.pure.json'), root).map((p) =>
    `${p.file}:${p.line} ${p.message}`.replaceAll('packages/host/src/', 'src/'),
  );
}

const PAGE_TAKEN =
  "src/rules.ts:1 takes the value `page` from src/page.ts, which isn't in the list";
const PAGE_LOADED =
  "src/rules.ts:1 loads src/page.ts, which isn't in the list (for types alone, use `import type`)";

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
    [
      'an import of types only, without `import type`',
      "import { type Shape } from './page';\nexport type S = Shape;",
    ],
    ['an import of nothing', "import {} from './page';\nexport const t = 1;"],
    ['an export of types only', "export { type Shape } from './page';"],
    ['a dynamic import', "export const t = import('./page');"],
  ])('fails on %s', (_, code) => {
    expect(check(code)).toEqual([PAGE_LOADED]);
  });

  it('fails on a syntax error', () => {
    expect(check('export const n = 1 +;')).toContainEqual(
      expect.stringContaining('Expression expected'),
    );
  });

  it('fails on a type error of its own, and on an import that leads nowhere', () => {
    expect(check("export const n: number = 'x';")).toHaveLength(1);
    expect(check("import { gone } from './gone';\nexport const n = gone;")).not.toEqual([]);
  });
});

describe('what would hide a browser name', () => {
  const DOM = '/// <reference lib="dom" />';

  it.each([
    ['a lib', DOM],
    ['types', '/// <reference types="node" />'],
    ['a file', '/// <reference path="./page.ts" />'],
  ])('fails on a `/// <reference>` line for %s', (_, line) => {
    expect(check(`${line}\nexport const t = 1;`)).toContainEqual(
      expect.stringMatching(/^src\/rules\.ts:1 `\/\/\/ <reference>` to /),
    );
  });

  it('fails on one in a file that only a type comes from', () => {
    const found = check(
      "import type { El } from './el';\nexport const t = (_: El) => document.title;",
      { 'src/el.ts': `${DOM}\nexport type El = HTMLElement;\n` },
    );
    expect(found).toEqual([
      'src/el.ts:1 `/// <reference>` to dom brings its names into every listed file',
    ]);
  });

  it.each(['ignore', 'expect-error', 'nocheck'])('fails on `@ts-%s`', (word) => {
    expect(check(`// @ts-${word}\nexport const t = document.title;`)).toEqual([
      `src/rules.ts:1 \`@ts-${word}\` hides what this check looks for`,
    ]);
  });

  it.each([
    'declare const document: { title: string };',
    'declare function setTimeout(f: () => void): void;',
    'declare global { var setTimeout: (f: () => void) => void; }',
  ])('fails on `%s`', (line) => {
    expect(check(`${line}\nexport const t = 1;`)).toEqual([
      "src/rules.ts:1 `declare` names something this file doesn't have",
    ]);
  });
});

const lists = (files: string[]) => ({ 'tsconfig.pure.json': config(files) });

describe('the list', () => {
  const DROPPED = "src/rules.ts:1 is marked as pure, but isn't in packages/host/tsconfig.pure.json";

  it('fails when a marked file is dropped from it', () => {
    expect(check('document.title;', lists(['src/plain.ts']))).toEqual([DROPPED]);
  });

  it('fails when it is empty, with or without marked files', () => {
    expect(check('document.title;', lists([]))).toContain(DROPPED);
    const none = { ...lists([]), 'src/rules.ts': '', 'src/plain.ts': '' };
    expect(check('', none)).toEqual(['packages/host/tsconfig.pure.json:1 lists no files']);
  });

  it('fails when a listed file has no mark', () => {
    expect(check('', { 'src/rules.ts': 'export const n = 1;\n' })).toEqual([
      `src/rules.ts:1 is listed as pure, but has no comment \`${MARK}\``,
    ]);
  });

  it('names the config when a listed file was renamed or deleted', () => {
    const found = check('', lists(['src/rules.ts', 'src/plain.ts', 'src/gone.ts']));
    expect(found).toHaveLength(1);
    expect(found[0]).toMatch(
      /^packages\/host\/tsconfig\.pure\.json:1 lists .*src\/gone\.ts, which doesn't exist$/,
    );
  });

  it('fails on an error in the config', () => {
    const wrong = { 'tsconfig.pure.json': config(['src/rules.ts', 'src/plain.ts'], { lib: 1 }) };
    expect(check('export const n = 1;', wrong)).toContainEqual(
      expect.stringMatching(/^packages\/host\/tsconfig\.pure\.json:\d+ .*'lib'/),
    );
  });
});

const run = (root: string) =>
  spawnSync(process.execPath, [join(import.meta.dirname, 'pure.ts'), root], { encoding: 'utf8' });

describe('the script', () => {
  it('exits 1 and says why when something is wrong, and 0 when nothing is', () => {
    const bad = run(repo('export const t = document.title;'));
    expect(bad.stderr).toContain("Cannot find name 'document'");
    expect(bad.status).toBe(1);
    expect(run(repo('export const n = 1;')).status).toBe(0);
  });
});
