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

const config = (files: string[], more: object = {}): string => JSON.stringify({ files, ...more });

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
    ['console', 'export const f = () => console.warn(1);'],
  ])('fails on %s', (name, code) => {
    const found = check(code);
    expect(found).toHaveLength(1);
    expect(found[0]).toContain(
      `src/rules.ts:1 Cannot find name '${name}'. A pure module has nothing of the browser's`,
    );
    expect(found[0]).not.toContain('lib');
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

  it('names the line that takes it', () => {
    expect(check("\nexport { page } from './page';")).toEqual([
      PAGE_TAKEN.replace('rules.ts:1', 'rules.ts:2'),
    ]);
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

  it('names the line in a package only when none outside packages is to blame', () => {
    const dep = { 'node_modules/dep/index.d.ts': `${DOM}\nexport type A = 1;\n` };
    const code = "import type { A } from 'dep';\nexport type B = A;";
    const line = '`/// <reference>` to dom brings its names into every listed file';
    expect(check(code, dep)).toEqual([`packages/host/node_modules/dep/index.d.ts:1 ${line}`]);
    expect(check(`\n${DOM}\n${code}`, dep)).toEqual([`src/rules.ts:2 ${line}`]);
  });

  it.each([
    ['// @ts-ignore', '@ts-ignore'],
    ['// @ts-expect-error: why', '@ts-expect-error'],
    ['// @ts-nocheck', '@ts-nocheck'],
    ['// @TS-NOCHECK', '@TS-NOCHECK'],
    ['/* @ts-ignore */', '@ts-ignore'],
  ])('fails on `%s`', (comment, word) => {
    expect(check(`\n${comment}\nexport const t = document.title;`)).toContain(
      `src/rules.ts:2 \`${word}\` hides what this check looks for`,
    );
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

describe('what only looks like it', () => {
  it.each([
    ['a comment about `@ts-ignore`', '// We never use a @ts-ignore here.\nexport {};'],
    ['a string with it', "export const s = 'use @ts-ignore';"],
    [
      'a branded type',
      'declare const brand: unique symbol;\nexport type Id = string & { [brand]: 1 };',
    ],
    ['`export type … from` an unlisted file', "export type { Shape } from './page';"],
  ])('passes %s', (_, code) => {
    expect(check(code)).toEqual([]);
  });
});

describe('the list', () => {
  const DROPPED = "src/rules.ts:1 is marked as pure, but isn't in packages/host/tsconfig.pure.json";

  it('fails when a marked file is dropped from it', () => {
    expect(check('document.title;', lists(['src/plain.ts']))).toEqual([DROPPED]);
  });

  it.each([
    ['is empty', config([]), "The 'files' list in config file"],
    ['is missing', '{}', "The 'files' list in config file"],
    ['is no JSON', '{ "files": ["src/rules.ts", }', 'expected'],
    [
      'comes with `DOM`',
      config(['src/rules.ts'], { compilerOptions: { lib: ['DOM'] } }),
      'has `compilerOptions`, but may only have `files`',
    ],
    [
      'comes with `noCheck`',
      config(['src/rules.ts'], { compilerOptions: { noCheck: true } }),
      'has `compilerOptions`, but may only have `files`',
    ],
    [
      'extends a config',
      config(['src/rules.ts'], { extends: './other.json' }),
      'has `extends`, but may only have `files`',
    ],
  ])('fails when it %s, and says only that', (_, text, message) => {
    const found = check('export const t = document.title;', {
      'tsconfig.pure.json': text,
      'other.json': '{}',
    });
    expect(found).toHaveLength(1);
    expect(found[0]).toMatch(/^packages\/host\/tsconfig\.pure\.json:1 /);
    expect(found[0]).toContain(message);
  });

  it('checks a listed `.d.ts` like the others', () => {
    const text = `// ${MARK}\nexport type E = HTMLElement;\n`;
    const found = check('', {
      ...lists(['src/plain.ts', 'src/rules.ts', 'src/e.d.ts']),
      'src/e.d.ts': text,
    });
    expect(found).toHaveLength(1);
    expect(found[0]).toContain("src/e.d.ts:2 Cannot find name 'HTMLElement'");
  });

  it('does not take the mark from a string', () => {
    const text = `export const s =\n  '${MARK}';\n`;
    expect(check('', { 'src/rules.ts': text })).toHaveLength(1);
  });

  it('fails when the config is gone', () => {
    const root = repo('');
    rmSync(join(root, 'packages/host/tsconfig.pure.json'));
    expect(impurities(join(root, 'packages/host/tsconfig.pure.json'), root)).toEqual([
      { file: 'packages/host/tsconfig.pure.json', line: 1, message: "doesn't exist" },
    ]);
  });

  it('takes a marked file from any folder', () => {
    const files = { ...lists(['src/rules.ts', 'src/plain.ts', 'test/more.mts']) };
    expect(check('', { ...files, 'test/more.mts': `// ${MARK}\nexport {};\n` })).toEqual([]);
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
