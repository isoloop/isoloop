import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { plainText, readSurface, type SurfaceExport } from '../docs/read-api.ts';
import { changedPackages, compareSurfaces, namesOf, typedEntries } from './api-surface.ts';

/** A package's declaration files, as tsdown writes them. `index.d.ts` is the entry point. */
type Files = Record<string, string>;
/** `changed` is the exports the check must report, as `name`, `name (new)` or `name (gone)`. */
type Case = { before: Files; after: Files; changed: string[] };

/** A kernel in one file, and what `edit` makes of it. */
const KERNEL = `/** Options. */
type Limits = { pools: number };
interface KernelConfig {
  /** Limits for pools. */
  limits?: Limits;
  /** @internal */
  probe?: string;
}
/** The kernel. */
interface Kernel {
  /** Reads. */
  isolates(): string[];
  syncRoute(): void;
  /** @internal */
  crashBus(): void;
}
/** Starts a kernel. */
declare function createKernel(config: KernelConfig): Kernel;
export { type Kernel, type KernelConfig, createKernel };
`;
const kernel = (from = '', to = ''): Files => ({ 'index.d.ts': KERNEL.replace(from, to) });
const edit = (from: string, to: string, changed: string[]): Case => ({
  before: kernel(),
  after: kernel(from, to),
  changed,
});

/** The same kernel after its types moved to a file of their own, which became a chunk. */
const MOVED: Files = {
  'kernel-types-Ab3_x-9Z.d.ts': `${KERNEL.slice(0, KERNEL.indexOf('/** Starts'))}export { Kernel as n, KernelConfig as t };\n`,
  'index.d.ts': `import { n as Kernel, t as KernelConfig } from "./kernel-types-Ab3_x-9Z.js";
/** Starts a kernel. */
declare function createKernel(config: KernelConfig): Kernel;
export { type Kernel, type KernelConfig, createKernel };
`,
};

/** Two private types of one name, in a chunk each, and `limit` takes the one `from` holds. */
const twoLimits = (from: 'a' | 'b'): Files => ({
  'a-AAAAAAAA.d.ts':
    'type Limits = { remote: string };\ninterface Foo { o: Limits }\nexport { Limits as n, Foo as t };',
  'b-BBBBBBBB.d.ts':
    'type Limits = { count: number };\ninterface Bar { o: Limits }\nexport { Limits as n, Bar as t };',
  'index.d.ts': `import { t as Foo } from "./a-AAAAAAAA.js";
import { t as Bar } from "./b-BBBBBBBB.js";
import { n as Limits } from "./${from === 'a' ? 'a-AAAAAAAA' : 'b-BBBBBBBB'}.js";
declare function limit(r: Limits): void;
export { type Bar, type Foo, limit };`,
});

const CLIENT = `/** The URLs. */
declare module 'virtual:workers' {
  const workers: { isolate: string; bus?: string };
  export default workers;
}
declare module '*?isolate' {
  const url: string;
  export default url;
}
`;
const one = (text: string): Files => ({ 'index.d.ts': text });
const pair = (before: string, after: string, changed: string[]): Case => ({
  before: one(before),
  after: one(after),
  changed,
});

const CASES: Record<string, Case> = {
  'nothing changed': edit('', '', []),
  // `createKernel` comes after an interface whose last member is `@internal`.
  'a parameter added': edit('KernelConfig): Kernel;', 'KernelConfig, extra?: number): Kernel;', [
    'createKernel',
  ]),
  "a parameter's type changed": edit('config: KernelConfig', 'config: KernelConfig | undefined', [
    'createKernel',
  ]),
  'an export removed': edit(', createKernel }', ' }', ['createKernel (gone)']),
  'an export renamed': edit(', createKernel }', ', createKernel as makeKernel }', [
    'createKernel (gone)',
    'makeKernel (new)',
  ]),
  "an interface's method changed": edit('syncRoute(): void', 'syncRoute(force?: boolean): void', [
    'Kernel',
    'createKernel',
  ]),
  'a private type changed': edit('pools: number', 'pools: string', [
    'KernelConfig',
    'createKernel',
  ]),
  'an @internal member changed': edit('crashBus(): void', 'crashBus(x: number): void', []),
  'an @internal member removed': edit('  /** @internal */\n  probe?: string;\n', '', []),
  'only comments and formatting changed': edit(
    '/** Reads. */\n  isolates()',
    '// x\n isolates( )',
    [],
  ),
  // Moves.
  'types moved to another file': { before: kernel(), after: MOVED, changed: [] },
  'types moved, and one changed': {
    before: kernel(),
    after: {
      ...MOVED,
      'kernel-types-Ab3_x-9Z.d.ts': (MOVED['kernel-types-Ab3_x-9Z.d.ts'] ?? '').replace(
        'syncRoute()',
        'syncRoute(force?: boolean)',
      ),
    },
    changed: ['Kernel', 'createKernel'],
  },
  'a re-export that moved': {
    before: {
      'a.d.ts': 'export type M = { a: string };',
      'index.d.ts': "export type { M } from './a.js';",
    },
    after: {
      'a.d.ts': "export type { M } from './b.js';",
      'b.d.ts': 'export type M = { a: string };',
      'index.d.ts': "export type { M } from './a.js';",
    },
    changed: [],
  },
  'a private type renamed': pair(
    'type A = { x: 1 };\nexport declare const v: A;\nexport {};',
    'type B$1 = { x: 1 };\nexport declare const v: B$1;\nexport {};',
    [],
  ),
  // Types of the same name.
  "a package's own type becomes TypeScript's": pair(
    'interface Report { remote: string }\ndeclare function log(r: Report): void;\nexport { log };',
    'declare function log(r: Report): void;\nexport { log };',
    ['log'],
  ),
  'a private type switched to its namesake in another chunk': {
    before: twoLimits('a'),
    after: twoLimits('b'),
    changed: ['limit'],
  },
  'a private type switched to its namesake in one file': pair(
    'type O = { a: 1 };\ntype O$1 = { b: 1 };\ndeclare function f(o: O): O$1;\nexport { f };',
    'type O = { a: 1 };\ntype O$1 = { b: 1 };\ndeclare function f(o: O$1): O$1;\nexport { f };',
    ['f'],
  ),
  'two private types swapped': pair(
    'type D = "a";\ntype D$1 = "b";\nexport declare const x: D;\nexport declare const y: D$1;',
    'type D = "a";\ntype D$1 = "b";\nexport declare const x: D$1;\nexport declare const y: D;',
    ['x', 'y'],
  ),
  "another package's type switched to its namesake": pair(
    "import { Id } from '../../other/dist/index.js';\nexport declare const id: Id;",
    "import { Id } from '../../other/dist/extra.js';\nexport declare const id: Id;",
    ['id'],
  ),
  "a re-export of another package's type switched to another": pair(
    "export type { Id as T } from '../../other/dist/index.js';",
    "export type { Name as T } from '../../other/dist/index.js';",
    ['T'],
  ),
  'an export that means another declaration': pair(
    'type A = 1;\ntype B = 2;\nexport { type A as T };',
    'type A = 1;\ntype B = 2;\nexport { type B as T };',
    ['T'],
  ),
  // `@internal`.
  'an @internal export changed': pair(
    '/** @internal */\nexport declare const a: 1;\nexport declare const b: 1;',
    '/** @internal */\nexport declare const a: 2;\nexport declare const b: 1;',
    [],
  ),
  'an export after an @internal one changed': pair(
    '/** One. */\nexport interface A {\n  /** @internal */\n  x: 1;\n}\n/** Two. */\nexport declare const b: 1;',
    '/** One. */\nexport interface A {\n  /** @internal */\n  x: 1;\n}\n/** Two. */\nexport declare const b: 2;',
    ['b'],
  ),
  'a comment that only mentions the tag': pair(
    '/** Not marked `@internal`. */\nexport declare const a: 1;',
    '/** Not marked `@internal`. */\nexport declare const a: 2;',
    ['a'],
  ),
  'an overload next to an @internal one changed': pair(
    '/** @internal */\nexport declare function f(a: 1): void;\nexport declare function f(a: 2): void;',
    '/** @internal */\nexport declare function f(a: 1): void;\nexport declare function f(a: 3): void;',
    ['f'],
  ),
  "a type behind a public export's @internal type changed": pair(
    'type Style = { a: 1 };\n/** @internal */\ndeclare class El { style: Style }\nexport interface Dom { el: El }\nexport { El };',
    'type Style = { a: 2 };\n/** @internal */\ndeclare class El { style: Style }\nexport interface Dom { el: El }\nexport { El };',
    ['Dom'],
  ),
  'a type only @internal members name changed': pair(
    'type Owner = { a: 1 };\nexport declare class El {\n  /** @internal */\n  owner: Owner;\n}\nexport {};',
    'type Owner = { a: 2 };\nexport declare class El {\n  /** @internal */\n  owner: Owner;\n}\nexport {};',
    [],
  ),
  'an export became @internal': pair(
    'export declare const a: 1;',
    '/** @internal */\nexport declare const a: 1;',
    ['a (gone)'],
  ),
  // Other shapes.
  'a type inside a namespace changed': pair(
    'interface A { a: 1 }\ndeclare namespace ns_d_exports { export { A } }\nexport { ns_d_exports as ns };',
    'interface A { a: 2 }\ndeclare namespace ns_d_exports { export { A } }\nexport { ns_d_exports as ns };',
    ['ns'],
  ),
  'a string that looks like a comment changed': pair(
    'export type Glob = "src/**/*.ts" | "a  b";',
    'export type Glob = "lib/**/*.ts" | "a  b";',
    ['Glob'],
  ),
  'a type query changed': pair(
    'declare const d: { a: 1 };\nexport type T = typeof d;\nexport {};',
    'declare const d: { a: 2 };\nexport type T = typeof d;\nexport {};',
    ['T'],
  ),
  'a global declared in a chunk changed': {
    before: {
      'g.d.ts': 'export {};\ndeclare global { interface Window { a: 1 } }',
      ...one("import './g.js';\nexport declare const a: 1;"),
    },
    after: {
      'g.d.ts': 'export {};\ndeclare global { interface Window { a: 2 } }',
      ...one("import './g.js';\nexport declare const a: 1;"),
    },
    changed: ['declarations'],
  },
  // A file of ambient modules, such as @isoloop/vite's client.d.ts.
  'an ambient module changed': pair(CLIENT, CLIENT.replace('; bus?: string', ''), ['declarations']),
  "an ambient module's comment changed": pair(CLIENT, CLIENT.replace('The URLs', 'URLs'), []),
  'an ambient module removed': pair(CLIENT, CLIENT.slice(0, CLIENT.indexOf("declare module '*")), [
    'declarations',
  ]),
};

let root = '';
const write = (file: string, text: string): void => {
  mkdirSync(dirname(join(root, file)), { recursive: true });
  writeFileSync(join(root, file), text);
};
const read = new Map<string, SurfaceExport[]>();
const sides = (name: string): [string, string] => {
  const n = Object.keys(CASES).indexOf(name);
  return [`c${n}-before`, `c${n}-after`];
};
/** A case's exports on one side, with the same entry point on both. */
const side = (pkg: string): SurfaceExport[] =>
  (read.get(pkg) ?? []).map(({ name, decls }) => ({ entry: 'x', name, decls }));
const compared = (name: string): ReturnType<typeof compareSurfaces> => {
  const [before, after] = sides(name);
  return compareSurfaces(side(before), side(after));
};

beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'api-surface-')));
  write('packages/other/dist/index.d.ts', 'export type Id = string;\nexport type Name = string;');
  write('packages/other/dist/extra.d.ts', 'export type Id = number;');
  const files = ['index', 'extra'].map((f) => ({
    entry: `other/${f}`,
    file: join(root, `packages/other/dist/${f}.d.ts`),
  }));
  for (const [name, c] of Object.entries(CASES)) {
    const [before, after] = sides(name);
    for (const [pkg, sources] of [
      [before, c.before],
      [after, c.after],
    ] as const) {
      for (const [file, text] of Object.entries(sources))
        write(`packages/${pkg}/dist/${file}`, text);
      files.push({ entry: pkg, file: join(root, `packages/${pkg}/dist/index.d.ts`) });
    }
  }
  for (const e of readSurface(files, root)) read.set(e.entry, [...(read.get(e.entry) ?? []), e]);
});
afterAll(() => rmSync(root, { recursive: true }));

describe('compareSurfaces', () => {
  it.each(Object.entries(CASES))('%s', (name, c) => {
    expect((compared(name)?.exports ?? []).map((e) => e.replace('x: ', ''))).toEqual(c.changed);
  });

  it('shows the declarations that changed, and no others', () => {
    expect(compared('types moved, and one changed')).toMatchObject({
      added: ['interface Kernel{isolates():string[];syncRoute(force?:boolean):void;}'],
      removed: ['interface Kernel{isolates():string[];syncRoute():void;}'],
    });
  });

  it('shows what a name means when the text is the same', () => {
    const change = compared("another package's type switched to its namesake");
    expect(change?.added).toEqual(['const #0:«other/extra other:Id»']);
    expect(change?.removed).toEqual(['const #0:«other/index other:Id»']);
  });
});

describe('changedPackages', () => {
  const kept = { entry: '@x/a', name: 'a', decls: [{ text: '1', shown: '1' }] };
  const other = { entry: '@x/b', name: 'b', decls: [{ text: '2', shown: '2' }] };
  it('reports a package that is gone, one that is new, and none that is the same', () => {
    const both = new Map([
      ['@x/a', [kept]],
      ['@x/b', [other]],
    ]);
    const without = new Map([['@x/a', [kept]]]);
    expect(changedPackages(both, both)).toEqual([]);
    expect(changedPackages(both, without)).toMatchObject([
      { name: '@x/b', gone: true, exports: ['@x/b: b (gone)'] },
    ]);
    expect(changedPackages(without, both)).toMatchObject([
      { name: '@x/b', gone: false, exports: ['@x/b: b (new)'] },
    ]);
  });
});

describe('namesOf', () => {
  it('leaves out ambient declarations', () => {
    expect(namesOf(side(sides('nothing changed')[0]))).toEqual(
      new Set(['Kernel', 'KernelConfig', 'createKernel']),
    );
    expect(namesOf(side(sides('an ambient module changed')[0]))).toEqual(new Set());
  });
});

describe('plainText', () => {
  it("drops comments, formatting and a chunk's hash, and leaves strings alone", () => {
    expect(plainText('export declare  const a : import("./x-AbCd_-12.js").T; // y')).toBe(
      'const a:import("./x.js").T',
    );
    expect(plainText('type A = "a  /* b */" /* c */ | \'//\';')).toBe('type A="a  /* b */"|\'//\'');
  });
});

describe('typedEntries', () => {
  it('finds every published entry point with types, dist or not', () => {
    const entries = typedEntries(process.cwd());
    expect(entries.get('@isoloop/vite')?.map((e) => e.entry)).toEqual([
      '@isoloop/vite',
      '@isoloop/vite/client',
    ]);
    expect(entries.get('@isoloop/host')?.map((e) => e.entry)).toEqual([
      '@isoloop/host',
      '@isoloop/host/dev-mcp',
    ]);
    // Scripts have no types.
    expect(entries.get('@isoloop/bus')?.map((e) => e.entry)).not.toContain('@isoloop/bus/worker');
  });
});
