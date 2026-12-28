import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { packageDir } from '../docs/read-api.ts';
import { readSurface, type SurfaceExport } from '../docs/read-surface.ts';
import {
  changedPackages,
  compareSurfaces,
  namesOf,
  publishedEntries,
  surfaces,
} from './api-surface.ts';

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

const CLASS = 'export declare class C { a: 1 }';
const OBJ = 'export interface A { a: 1 }';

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
  'an @internal overload behind an export changed': pair(
    '/** @internal */\ndeclare function f(a: 1): void;\ndeclare function f(a: 2): void;\nexport declare const g: typeof f;\nexport {};',
    '/** @internal */\ndeclare function f(a: 3): void;\ndeclare function f(a: 2): void;\nexport declare const g: typeof f;\nexport {};',
    [],
  ),
  "an enum's last member, @internal, removed": pair(
    'export declare enum E {\n  A = 0,\n  /** @internal */\n  B = 1\n}',
    'export declare enum E {\n  A = 0\n}',
    [],
  ),
  "an enum's first member, @internal, removed": pair(
    'export declare enum E {\n  /** @internal */\n  A = 0, // a\n  B = 1\n}',
    'export declare enum E {\n  B = 1\n}',
    [],
  ),
  "a type literal's last member, @internal, removed": pair(
    'export type T = {\n  a: 1,\n  /** @internal */\n  b: 2\n};',
    'export type T = { a: 1 };',
    [],
  ),
  "a namespace's @internal name removed": pair(
    'interface A { a: 1 }\n/** @internal */\ninterface B { b: 1 }\ndeclare namespace n { export { A, B } }\nexport { n };',
    'interface A { a: 1 }\ndeclare namespace n { export { A } }\nexport { n };',
    [],
  ),
  'a name in a namespace changed': pair(
    'interface A { a: 1 }\ndeclare namespace n { export { A } }\nexport { n };',
    'interface A { a: 1 }\ndeclare namespace n { export { A as B } }\nexport { n };',
    ['n'],
  ),
  "a namespace's list reordered": pair(
    'interface A { a: 1 }\ninterface B { b: 1 }\ndeclare namespace n { export { A, B } }\nexport { n };',
    'interface A { a: 1 }\ninterface B { b: 1 }\ndeclare namespace n { export { type B, A } }\nexport { n };',
    [],
  ),
  // Values and types.
  ...Object.fromEntries(
    Object.entries({
      class: 'declare class C { a: 1 }',
      function: 'declare function C(): void;',
      const: 'declare const C: 1;',
      enum: 'declare enum C { a }',
    }).map(([kind, c]): [string, Case] => [
      `a ${kind} exported as a type only`,
      pair(`${c}\nexport { C };`, `${c}\nexport { type C };`, ['C']),
    ]),
  ),
  'a class imported as a type and exported': {
    before: { 'c.d.ts': CLASS, ...one("import { C } from './c.js';\nexport { C };") },
    after: { 'c.d.ts': CLASS, ...one("import type { C } from './c.js';\nexport { C };") },
    changed: ['C'],
  },
  'a class that comes through `export type *`': {
    before: { 'c.d.ts': CLASS, ...one("export * from './c.js';") },
    after: { 'c.d.ts': CLASS, ...one("export type * from './c.js';") },
    changed: ['C'],
  },
  "a namespace's class exported as a type only": pair(
    `${CLASS}\ndeclare namespace n { export { C } }\nexport { n };`,
    `${CLASS}\ndeclare namespace n { export { type C } }\nexport { n };`,
    ['n'],
  ),
  'an interface listed with and without `type`': pair(
    'interface A { a: 1 }\ntype B = 1;\nexport { A, B };',
    'interface A { a: 1 }\ntype B = 1;\nexport { type A, type B };',
    [],
  ),
  'an export of its own that hides a value from a star': {
    before: { 'c.d.ts': CLASS, ...one("export * from './c.js';") },
    after: { 'c.d.ts': CLASS, ...one("export * from './c.js';\nexport type { C } from './c.js';") },
    changed: ['C'],
  },
  'a star that comes back to its own module': {
    before: {
      'c.d.ts': `${CLASS}\nexport * from './index.js';`,
      ...one("export * from './c.js';"),
    },
    after: { 'c.d.ts': CLASS, ...one("export * from './c.js';") },
    changed: [],
  },
  // Default exports.
  ...Object.fromEntries(
    ['class C { a: 1 }', 'function C(): void;', 'interface C { a: 1 }'].map((c): [string, Case] => [
      `a default ${c.split(' ')[0]} exported in a list`,
      pair(
        `export default ${c}`,
        `${c.startsWith('i') ? '' : 'declare '}${c}\nexport { C as default };`,
        [],
      ),
    ]),
  ),
  'a default class changed': pair(
    'export default class C { a: 1 }',
    'export default class C { a: 2 }',
    ['default'],
  ),
  // Parameters.
  ...Object.fromEntries(
    Object.entries({
      'an object': ['{ a, b }: { a: 1; b: 2 }', 'a', 'b'],
      'an array': ['[a, b]: [1, 2]', 'a', 'b'],
      'a nested object': ['{ o: { a, ...b } }: { o: { a: 1; c: 2 } }', 'a', 'b'],
    }).map(([kind, [param, a, b]]): [string, Case] => [
      `the type of a name from ${kind} parameter switched to another's`,
      pair(
        `export declare function f(${param}): typeof ${a};`,
        `export declare function f(${param}): typeof ${b};`,
        ['f'],
      ),
    ]),
  ),
  // Constants that are taken apart.
  ...Object.fromEntries(
    Object.entries({
      'an object': ['{ x, y }', '{ x: 1; y: 2 }', '{ x: 3; y: 2 }'],
      'an array': ['[x, y]', '[1, 2]', '[3, 2]'],
    }).flatMap(([kind, [names, type, other]]): [string, Case][] => {
      const text = (of: string, from = type): string =>
        `declare const ${names}: ${from};\nexport declare const v: typeof ${of};\nexport {};`;
      return [
        [`a type taken from ${kind} switched to another's`, pair(text('x'), text('y'), ['v'])],
        [`a type taken from ${kind} changed`, pair(text('x'), text('x', other), ['v'])],
      ];
    }),
  ),
  ...Object.fromEntries(
    Object.entries({
      'one of two parameters': [
        'f({ x }: P, { y }: P): typeof x',
        'f({ x }: P, { y }: P): typeof y',
      ],
      'a parameter': ['f({ x }: P): typeof x', 'f({ y }: P): typeof y'],
      'a nested parameter': ['f({ o: { x } }: O): typeof x', 'f({ o: { y } }: O): typeof y'],
      'a parameter with a rest': ['f({ x, ...r }: P): typeof r', 'f({ y, ...r }: P): typeof r'],
      'a constant': ['const { x }: P;', 'const { y }: P;'],
      'one of a few constants': ['const { x, z }: P;', 'const { y, z }: P;'],
      'a nested constant': ['const { o: { x } }: O;', 'const { o: { y } }: O;'],
      'a constant in an array': ['const [{ x }]: [P];', 'const [{ y }]: [P];'],
      'one of two constants': [
        'const { x }: P; declare const { y }: P;',
        'const { x }: P; declare const { y }: P; ',
      ],
    }).flatMap(([kind, sides]): [string, Case][] => {
      const [a, b] = sides.map((decl, i) => {
        const v = `export declare const v: typeof ${i === 0 ? 'x' : 'y'};\nexport {};`;
        const types = 'type P = { x: 1; y: 2; z: 3 };\ntype O = { o: P };\n';
        return decl.startsWith('f')
          ? `${types}export declare function ${decl};`
          : `${types}declare ${decl}\n${v}`;
      });
      const changed = kind.includes('parameter') ? ['f'] : ['v'];
      return [
        [`a property taken from ${kind} switched to another`, pair(a ?? '', b ?? '', changed)],
        [`a property taken from ${kind} switched back`, pair(b ?? '', a ?? '', changed)],
      ];
    }),
  ),
  ...Object.fromEntries(
    Object.entries({
      'a property': ['{ x: a }', '{ x: b }', '{ x: 1; y: 2 }'],
      'a property without one': ['{ b }', '{ b: a }', '{ b: 1 }'],
      'the rest': ['{ x, ...a }', '{ x, ...b }', '{ x: 1; y: 2 }'],
      'an array': ['[a]', '[b]', '[1]'],
    }).map(([kind, [from, to, type]]): [string, Case] => {
      const text = (names = ''): string =>
        `declare const ${names}: ${type};\nexport declare const v: typeof ${/a/.test(names) ? 'a' : 'b'};\nexport {};`;
      return [`the local name for ${kind} changed`, pair(text(from), text(to), [])];
    }),
  ),
  ...Object.fromEntries(
    [
      ['{ x }', '{ x: y }'],
      ['{ x }', '{ x: y, ...z }'],
      ['{ ...x }', '{ ...y }'],
      ['[x]', '[y]'],
    ].map(([outer, inner]): [string, Case] => {
      const text = (of: string): string =>
        `export declare function f<T extends { x: 1 } & [1]>(${outer}: T, g: <T extends { x: 2 } & [2]>(${inner}: T) => typeof ${of}): void;`;
      return [
        `the type of ${outer} switched to ${inner} of another type parameter with that name`,
        pair(text('x'), text('y'), ['f']),
      ];
    }),
  ),
  'a comment after a template literal without a substitution changed': pair(
    'export type A = [`a`, /* b */ 1];',
    'export type A = [`a`, /* c */ 1];',
    [],
  ),
  'a template literal with a line break changed': pair(
    'export type A = `a\n${`b //c`}`;',
    'export type A = `a\n${`b //d`}`;',
    ['A'],
  ),
  'a comment after a string that looks like a substitution changed': pair(
    "export type A = ['${', /* b */ 1];",
    "export type A = ['${', /* c */ 1];",
    [],
  ),
  // Other shapes.
  'a type in a file exported as a namespace changed': {
    before: {
      'a.d.ts': "export * from './b.js';",
      'b.d.ts': 'export type M = 1;',
      ...one("export * as ns from './a.js';"),
    },
    after: {
      'a.d.ts': "export * from './b.js';",
      'b.d.ts': 'export type M = 2;',
      ...one("export * as ns from './a.js';"),
    },
    changed: ['ns'],
  },
  "an export added next to a type that's named through its module": {
    before: {
      'a.d.ts': OBJ,
      ...one("import * as ns from './a.js';\nexport type T = ns.A;"),
    },
    after: {
      'a.d.ts': `${OBJ}\nexport type B = 1;`,
      ...one("import * as ns from './a.js';\nexport type T = ns.A;"),
    },
    changed: [],
  },
  "another package's module switched to another": pair(
    "import * as o from '../../other/dist/index.js';\nexport type T = typeof o;",
    "import * as o from '../../other/dist/extra.js';\nexport type T = typeof o;",
    ['T'],
  ),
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
    changed: ['ambient declarations'],
  },
  // A file of ambient modules, such as @isoloop/vite's client.d.ts.
  'a global declared in a file that exports nothing changed': {
    before: { 'g.d.ts': 'interface G { a: 1 }', ...one("import './g.js';\nexport {};") },
    after: { 'g.d.ts': 'interface G { a: 2 }', ...one("import './g.js';\nexport {};") },
    changed: ['ambient declarations'],
  },
  'a global interface renamed': pair('interface G { a: 1 }', 'interface H { a: 1 }', [
    'ambient declarations',
  ]),
  'a global function renamed': pair('declare function g(): void;', 'declare function h(): void;', [
    'ambient declarations',
  ]),
  'an @internal global changed': pair(
    '/** @internal */\ndeclare const g: 1;\ndeclare const h: 1;',
    '/** @internal */\ndeclare const g: 2;\ndeclare const h: 1;',
    [],
  ),
  'an ambient module changed': pair(CLIENT, CLIENT.replace('; bus?: string', ''), [
    'ambient declarations',
  ]),
  "an ambient module's comment changed": pair(CLIENT, CLIENT.replace('The URLs', 'URLs'), []),
  'an ambient module added': pair(CLIENT.slice(0, CLIENT.indexOf("declare module '*")), CLIENT, [
    'ambient declarations',
  ]),
  "a module's global name changed": pair(
    'export declare const a: 1;\nexport as namespace A;',
    'export declare const a: 1;\nexport as namespace B;',
    ['ambient declarations'],
  ),
  'an ambient module removed': pair(CLIENT, CLIENT.slice(0, CLIENT.indexOf("declare module '*")), [
    'ambient declarations',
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
  const { exports, errors } = readSurface(files, root);
  // All the cases are one program, so their globals collide.
  expect(errors.filter((e) => !/redeclare|Duplicate|Subsequent/.test(e))).toEqual([]);
  for (const e of exports) read.set(e.entry, [...(read.get(e.entry) ?? []), e]);
});
afterAll(() => rmSync(root, { recursive: true }));

describe('compareSurfaces', () => {
  it.each(Object.entries(CASES))('%s', (name, c) => {
    expect((compared(name)?.exports ?? []).map((e) => e.replace('x: ', ''))).toEqual(c.changed);
  });

  it('shows the declarations that changed, and no others', () => {
    expect(compared('types moved, and one changed')).toMatchObject({
      added: ['interface Kernel{isolates():string[];syncRoute(force?:boolean):void}'],
      removed: ['interface Kernel{isolates():string[];syncRoute():void}'],
    });
  });

  it('shows what a name means when the text is the same', () => {
    const change = compared("another package's type switched to its namesake");
    expect(change?.added).toEqual(['const #0:«other/extra: Id»']);
    expect(change?.removed).toEqual(['const #0:«other/index: Id»']);
  });
});

describe('changedPackages', () => {
  const kept = { entry: '@x/a', name: 'a', decls: [{ text: '1', outside: [], shown: '1' }] };
  const other = { entry: '@x/b', name: 'b', decls: [{ text: '2', outside: [], shown: '2' }] };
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

describe('packageDir', () => {
  it("is the package's folder, whichever way the path is written", () => {
    expect(packageDir('/r/packages/host/dist/index.d.ts')).toBe('/r/packages/host/');
    expect(packageDir('/r/packages/vite/client.d.ts')).toBe('/r/packages/vite/');
    expect(packageDir('C:\\r\\packages\\host\\dist\\index.d.ts')).toBe('C:/r/packages/host/');
  });
});

describe('publishedEntries', () => {
  it('finds every published entry point, dist or not, with types or without', () => {
    const entries = publishedEntries(process.cwd());
    expect(entries.get('@isoloop/vite')?.map((e) => e.entry)).toEqual([
      '@isoloop/vite',
      '@isoloop/vite/client',
    ]);
    expect(entries.get('@isoloop/bus')?.map((e) => [e.entry, e.types !== undefined])).toEqual([
      ['@isoloop/bus', true],
      ['@isoloop/bus/testing', true],
      ['@isoloop/bus/worker', false],
    ]);
  });
});

/** Packages in a folder of their own: each one's package.json fields, `name` left out, and its files. */
let repos = 0;
function repo(packages: Record<string, { json: object; files?: Files }>): string {
  const at = `repo-${repos++}`;
  for (const [name, { json, files = {} }] of Object.entries(packages)) {
    write(`${at}/packages/${name}/package.json`, JSON.stringify({ name: `@x/${name}`, ...json }));
    for (const [file, text] of Object.entries(files))
      write(`${at}/packages/${name}/dist/${file}`, text);
  }
  return join(root, at);
}
const typed = (file: string) => ({ types: `./dist/${file}.d.ts`, import: `./dist/${file}.js` });
/** What the check reports between two such folders, by package. */
function reported(before: string, after: string): Record<string, string[]> {
  const [was, is] = [surfaces(before), surfaces(after)];
  expect([...was.errors, ...is.errors]).toEqual([]);
  return Object.fromEntries(
    changedPackages(was.packages, is.packages).map((c) => [c.name, c.exports]),
  );
}

/** A module that declares a global. */
const w = (a: 1 | 2): string => `export {};\ndeclare global { interface W { a: ${a} } }`;

/** A package whose ambient module passes on `names` of another. `A` and `B` there are one declaration. */
const passing = (names: string): string =>
  repo({
    a: {
      json: { exports: { '.': typed('index') } },
      files: one(
        `declare module 'k' { type T = 1; export { T as A, T as B }; }\ndeclare module 'm' { export { ${names} } from 'k'; }`,
      ),
    },
  });

/** A package with one entry point. */
const exporting = (target: object): string =>
  repo({ a: { json: { exports: { '.': target } }, files: one('export type A = 1;') } });

/** A package that imports another one's global. */
const importing = (a: 1 | 2): string => {
  const json = { exports: { '.': typed('index') } };
  return repo({
    a: { json, files: one("import '../../b/dist/index.js';\nexport {};") },
    b: { json, files: one(w(a)) },
  });
};

describe('surfaces', () => {
  const files = one('export type A = 1;');

  it('reports an entry point that is gone, with types, without, or exporting nothing', () => {
    const json = {
      exports: {
        '.': typed('index'),
        './worker': { import: './dist/w.js' },
        './empty': typed('empty'),
      },
    };
    const all = { ...files, 'empty.d.ts': 'export {};' };
    const before = repo({ a: { json, files: all } });
    const after = repo({ a: { json: { exports: { '.': typed('index') } }, files: all } });
    expect(reported(before, before)).toEqual({});
    expect(reported(before, after)).toEqual({
      '@x/a': ['worker', 'empty'].map((e) => `@x/a/${e}: the entry point (gone)`),
    });
  });

  it('reports a condition that is gone', () => {
    const { types, import: js } = typed('index');
    expect(reported(exporting({ types, import: js }), exporting({ types }))).toEqual({
      '@x/a': ['@x/a: the entry point'],
    });
  });

  it('reads what publishConfig publishes, and leaves out private packages', () => {
    const publishConfig = { exports: { '.': typed('index') } };
    const before = repo({
      a: { json: { exports: { '.': './src/index.ts' }, publishConfig }, files },
      b: { json: { private: true, exports: { '.': typed('index') } }, files },
    });
    const { packages } = surfaces(before);
    expect([...packages.keys()]).toEqual(['@x/a']);
    expect(packages.get('@x/a')?.map((e) => e.name)).toEqual([
      'the package',
      'the entry point',
      'A',
    ]);
  });

  it('reports a package without entry points that is gone', () => {
    const cli = { json: { bin: { x: './dist/cli.js' } } };
    const a = { json: { exports: { '.': typed('index') } }, files };
    expect(reported(repo({ a, cli }), repo({ a }))).toEqual({
      '@x/cli': ['@x/cli: the package (gone)'],
    });
  });

  it('gives a global to the entry points that import it, whichever file declares it', () => {
    const json = { exports: { '.': typed('index'), './b': typed('b'), './c': typed('c') } };
    const a = (more: Files) =>
      repo({ a: { json, files: { ...files, 'c.d.ts': 'export {};', ...more } } });
    const inEntry = a({ 'b.d.ts': w(1) });
    const chunk = (text: string, c = 'export {};') =>
      a({
        'g-AAAAAAAA.d.ts': text,
        'h.d.ts': "import './g-AAAAAAAA.js';\nexport {};",
        'b.d.ts': "import './h.js';\nexport {};",
        'c.d.ts': c,
      });
    expect(reported(inEntry, chunk(w(1)))).toEqual({});
    expect(reported(inEntry, chunk(w(2)))).toEqual({ '@x/a': ['@x/a/b: ambient declarations'] });
    expect(reported(inEntry, chunk(w(1), "import './h.js';\nexport {};"))).toEqual({
      '@x/a': ['@x/a/c: ambient declarations (new)'],
    });
  });

  it('reports another name for what an ambient module passes on', () => {
    const changed = { '@x/a': ['@x/a: ambient declarations'] };
    expect(reported(passing('A'), passing('B'))).toEqual(changed);
    expect(reported(passing('A as X'), passing('A as Y'))).toEqual(changed);
    expect(reported(passing('A as B'), passing('B'))).toEqual({});
  });

  it('gives a global in a file no import leads to to the first entry point', () => {
    const json = { exports: { '.': typed('index'), './b': typed('b') } };
    const at = (a: 1 | 2) =>
      repo({
        a: {
          json,
          files: {
            ...files,
            'b.d.ts': '/// <reference path="./g.d.ts" />\nexport {};',
            'g.d.ts': `interface W { a: ${a} }`,
          },
        },
      });
    expect(reported(at(1), at(2))).toEqual({ '@x/a': ['@x/a: ambient declarations'] });
  });

  it("gives a package's global to that package alone", () => {
    expect(reported(importing(1), importing(2))).toEqual({
      '@x/b': ['@x/b: ambient declarations'],
    });
  });

  const js = './dist/index.js';
  const types = './dist/index.d.ts';
  it.each<[string, object]>([
    ['conditions under `types`', { exports: { '.': { types: { import: types }, import: js } } }],
    ['types for a TypeScript version', { exports: { '.': { 'types@>=5': types, import: js } } }],
    ['`types` after another condition', { exports: { '.': { import: js, types } } }],
    ['conditions in conditions', { exports: { '.': { import: { types, default: js } } } }],
    ['another condition', { exports: { '.': { types, require: js } } }],
    ['a fallback', { exports: { '.': [{ types, import: js }, js] } }],
    ['a target without conditions', { exports: { '.': js } }],
    ['the main target itself', { exports: { types, import: js } }],
    ['a string', { exports: js }],
    ['a closed path', { exports: { './a': null } }],
    ['empty exports', { exports: [] }],
    ['closed exports', { exports: null, bin: js }],
    ['no exports', { exports: null, types, bin: './dist/cli.js' }],
    ['types next to the file', { exports: { '.': { import: js } } }],
    ['TypeScript next to the file', { exports: { '.': { import: './dist/s.js' } } }],
    ['TSX next to the file', { exports: { '.': { import: './dist/x.js' } } }],
    ['a path that is a pattern', { exports: { './*': { import: './dist/w.js' } } }],
    ['a target that is a pattern', { exports: { '.': { import: './dist/*/index.js' } } }],
    ['types that are a pattern', { exports: { '.': { types: './dist/*.d.ts', import: js } } }],
    ['types that are no declaration file', { exports: { '.': { types: './dist/index.ts' } } }],
    ['another kind of file', { exports: { '.': { types, import: './dist/index.css' } } }],
    ['a folder', { exports: { './': { import: './dist/' } } }],
    ['`main`', { main: './dist', bin: js }],
    ['`types`', { types, bin: js }],
    ['`typings`', { typings: types, bin: js }],
    ['`typesVersions`', { typesVersions: { '*': { '*': ['./dist/*'] } }, bin: js }],
    ['`main` in publishConfig', { publishConfig: { main: js }, bin: js }],
    ['neither entry points nor commands', {}],
  ])('gives one error for an entry point it does not read: %s', (_, json) => {
    const { errors } = surfaces(
      repo({ a: { json, files: { ...files, 's.ts': '', 'x.tsx': '' } } }),
    );
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(/^@x\/a\S*: this check can't read .* It reads `\{/);
  });

  it('gives one for a package with commands and types TypeScript finds by default', () => {
    const at = repo({ a: { json: { bin: js }, files } });
    expect(surfaces(at).errors).toEqual([]);
    writeFileSync(join(at, 'packages/a/index.d.ts'), 'export type A = 1;');
    expect(surfaces(at).errors).toHaveLength(1);
  });

  it('reports an entry point it does not read that is gone', () => {
    const [before, after] = [{ './b': js }, {}].map((more) => {
      const json = { exports: { '.': typed('index'), ...more } };
      return surfaces(repo({ a: { json, files } })).packages;
    });
    expect(changedPackages(before ?? new Map(), after ?? new Map())).toMatchObject([
      { exports: ['@x/a/b: the entry point (gone)'] },
    ]);
  });

  it("doesn't report a package when another one it uses exports more", () => {
    const user = {
      json: { exports: { '.': typed('index') } },
      files: one("import { Code } from '../../p/dist/index.js';\nexport declare const c: Code;"),
    };
    const json = { exports: { '.': typed('index'), './more': typed('more') } };
    const p = (more: string, index = '') => ({
      json,
      files: { ...one(`export type Code = 1;\n${index}`), 'more.d.ts': more },
    });
    const before = repo({ p: p('export type M = 1;'), user });
    // Another declaration of the same name, as two bundles have, then a second name for the same one.
    expect(
      reported(before, repo({ p: p('export type M = 1;\nexport type Code = 1;'), user })),
    ).toEqual({ '@x/p': ['@x/p/more: Code (new)'] });
    // A second name for the one it uses, in an entry point read before the other.
    const more = {
      ...user,
      files: one("import { M } from '../../p/dist/more.js';\nexport declare const m: M;"),
    };
    const m = 'export type M = 1;';
    expect(
      reported(repo({ p: p(m), more }), repo({ p: p(m, "export { M } from './more.js';"), more })),
    ).toEqual({ '@x/p': ['@x/p: M (new)'] });
    const alias = p("export type M = 1;\nexport { Code as Aaa } from './index.js';");
    expect(reported(before, repo({ p: alias, user }))).toEqual({
      '@x/p': ['@x/p/more: Aaa (new)'],
    });
  });
});
