import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { plainText, readSurface, type Surface } from './read-surface.ts';

/** A package's declaration files. `index.d.ts` is the entry point. */
type Files = Record<string, string>;
const one = (text: string): Files => ({ 'index.d.ts': text });

const root = realpathSync(mkdtempSync(join(tmpdir(), 'read-surface-')));
afterAll(() => rmSync(root, { recursive: true }));

/** Packages in a folder of their own. */
let repos = 0;
function repo(packages: Record<string, Files>): string {
  const at = join(root, `repo-${repos++}`);
  for (const [name, files] of Object.entries(packages)) {
    const dist = join(at, 'packages', name, 'dist');
    mkdirSync(dist, { recursive: true });
    for (const [file, text] of Object.entries(files)) writeFileSync(join(dist, file), text);
  }
  return at;
}

/** Reads one package's declarations. */
function surface(files: Files): Surface {
  const at = repo({ a: files });
  return readSurface([{ entry: 'a', file: join(at, 'packages/a/dist/index.d.ts') }], at);
}

describe('readSurface', () => {
  it("gives an error for a file that isn't there, and reads the others", () => {
    const at = repo({ a: one('export type A = 1;') });
    const files = ['index', 'nope'].map((f) => ({
      entry: f,
      file: join(at, `packages/a/dist/${f}.d.ts`),
    }));
    const { exports, errors } = readSurface(files, at);
    expect(errors).toEqual(["nope: dist/nope.d.ts isn't there"]);
    expect(exports.map((e) => `${e.entry}: ${e.name}`)).toEqual(['index: A']);
  });

  it("gives an error for `export =`, which it doesn't compare", () => {
    expect(surface(one('declare const a: 1;\nexport = a;')).errors).toEqual([
      "a: `export =` isn't compared",
    ]);
  });

  it.each([
    '// @ts-ignore',
    '//@ts-ignore',
    '/// @ts-ignore',
    '// @ts-expect-error: why',
    '// @TS-NOCHECK',
    '/* @ts-ignore */',
    '/** @ts-expect-error */',
    '/**\n * Why.\n * @ts-ignore */',
    '/* Why.\r@ts-ignore */',
    'export type B = 1; // @ts-ignore',
    // TypeScript doesn't obey these.
    '/** Not `@ts-ignore`. */',
    '//// @ts-nocheck',
    'export type S = "@ts-ignore";',
    // In a template literal, and after one with a backtick in a string.
    'export type T = `${\n  // @ts-ignore\n  Missing}`;',
    'export type T = `a${"`"}b`;\n// @ts-ignore\nexport declare const m: Missing;',
  ])('gives an error for a tag that can hide others: %j', (tag) => {
    const { errors } = surface(one(`${tag}\nexport type A = 1;`));
    expect(errors.join()).toContain('can hide its errors');
  });

  it.each([
    [
      'a re-export',
      "export type { X } from 'not-installed';",
      "Cannot find module 'not-installed'",
    ],
    ['a hidden re-export', "// @ts-ignore\nexport type { X } from 'not-installed';", "X can't be"],
    ['a hidden star', "// @ts-ignore\nexport * from 'not-installed';", 'can hide its errors'],
    ['a star', "export * from 'not-installed';", "Cannot find module 'not-installed'"],
    ['a name', 'export declare const a: Missing;', "Cannot find name 'Missing'"],
    ['the syntax', 'export declare const a: {;', 'expected'],
  ])("gives an error for %s it can't resolve", (_, text, error) => {
    expect(surface(one(text)).errors.join('\n')).toContain(error);
    expect(surface({ 'c.d.ts': text, ...one("import './c.js';\nexport {};") }).errors).not.toEqual(
      [],
    );
  });

  it("says where a name from elsewhere comes from, and keeps a parameter's name", () => {
    const { exports } = surface({
      'g.d.ts': 'export {};\ndeclare global { interface Report { mine: 1 } }',
      ...one(
        "import './g.js';\nexport declare function f(a: Intl.NumberFormat, b: typeof a, r: ReadableStream): void;",
      ),
    });
    expect(exports[0]?.decls).toMatchObject([
      {
        text: 'function #0(a:«».«»,b:typeof a,r:«»):void',
        outside: [['lib: Intl'], ['lib: Intl.NumberFormat'], ['lib: ReadableStream']],
      },
    ]);
  });

  it("names a declaration no entry point exports by its package's folder, not its path", () => {
    const at = repo({
      other: { 'hidden.d.ts': 'export type Id = 1;' },
      a: one(
        "import * as h from '../../other/dist/hidden.js';\nexport declare const f: (a: import('../../other/dist/hidden.js').Id, b: typeof h) => void;",
      ),
    });
    const file = join(at, 'packages/a/dist/index.d.ts');
    const { exports } = readSurface([{ entry: 'a', file }], at);
    expect(exports[0]?.decls[0]?.outside).toEqual([['other: Id'], ['other: *']]);
  });

  it("doesn't take a name that a third package passes a declaration on by", () => {
    const at = repo({
      p: one('export type Code = 1;'),
      q: one("export type { Code as Mine } from '../../p/dist/index.js';"),
      a: one("import { Code } from '../../p/dist/index.js';\nexport declare const c: Code;"),
    });
    const { exports } = readSurface(
      ['p', 'q', 'a'].map((n) => ({ entry: n, file: join(at, `packages/${n}/dist/index.d.ts`) })),
      at,
    );
    expect(exports.find((e) => e.name === 'c')?.decls[0]?.outside).toEqual([['p: Code']]);
  });

  it("gives TypeScript's name to a global another package adds to", () => {
    const at = repo({
      other: one('export {};\ndeclare global { interface Report { x: 1 } }'),
      a: one("import '../../other/dist/index.js';\nexport declare const r: Report;"),
    });
    const file = join(at, 'packages/a/dist/index.d.ts');
    const { exports } = readSurface([{ entry: 'a', file }], at);
    expect(exports[0]?.decls[0]?.outside).toEqual([['lib: Report']]);
  });
});

describe('plainText', () => {
  it("drops comments, formatting and a chunk's hash, and leaves strings alone", () => {
    expect(plainText('export declare  const a : import("./x-AbCd_-12.js").T; // y')).toBe(
      'const a:import("./x.js").T',
    );
    expect(plainText('type A = "a  /* b */" /* c */ | \'//\';')).toBe('type A="a  /* b */"|\'//\'');
    expect(plainText('type  A = `a${`b //c`}` ;')).toBe('type A=`a${`b //c`}` ');
  });
});
