// The API check's comparison (scripts/ci/api-check.ts): what each published
// package's declarations export, on the PR and on its base. Exports are compared
// by what their declarations mean, never by file or by private name
// (`readSurface` in scripts/docs/read-surface.ts), so moving a type changes nothing
// and an export whose type becomes another of the same name is a change.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  readSurface,
  sameDecl,
  type SurfaceDecl,
  type SurfaceExport,
} from '../docs/read-surface.ts';

const field = (v: unknown, k: string): unknown =>
  typeof v === 'object' && v !== null ? Reflect.get(v, k) : undefined;

/** One published entry point: the conditions it can be imported under, and its declaration file. One without types, such as a worker's script, has none. */
export type PublishedEntry = {
  entry: string;
  conditions: string[];
  types?: string;
  /** Declared in a way this check doesn't read, so TypeScript may find types there that it doesn't compare. */
  unread?: true;
};

/** What `publishedEntry` and `publishedEntries` read. Any other entry point is an error, since TypeScript may find types there that this check wouldn't compare. */
const SHAPES =
  'It reads `{ "types": "./a.d.ts", "import": "./a.js" }`, either of the two alone (`import` only when no declarations are next to the file), and a package with `bin` and no entry points';

const isPath = (v: unknown, end: string): v is string =>
  typeof v === 'string' && /^\.\/[^*]+$/.test(v) && v.endsWith(end);

/** Whether TypeScript finds types through a JS file, in one next to it. */
const typedBeside = (js: string): boolean =>
  ['.ts', '.tsx', '.d.ts'].some((end) => existsSync(js.replace(/\.js$/, end)));

function publishedEntry(entry: string, target: unknown, dir: string): PublishedEntry {
  const [types, js] = [field(target, 'types'), field(target, 'import')];
  const conditions = Object.keys(target ?? {});
  const shape = entry.includes('*') ? '' : conditions.join();
  if (shape === 'import' && isPath(js, '.js') && !typedBeside(join(dir, js)))
    return { entry, conditions };
  if (
    (shape === 'types' || (shape === 'types,import' && isPath(js, '.js'))) &&
    isPath(types, '.d.ts')
  )
    return { entry, conditions, types: join(dir, types) };
  return { entry, conditions: ['unread'], unread: true };
}

/** Published package name → its entry points: `dist` ones and hand-written ones (`@isoloop/vite/client`). */
export function publishedEntries(root: string): Map<string, PublishedEntry[]> {
  const out = new Map<string, PublishedEntry[]>();
  for (const folder of readdirSync(join(root, 'packages'))) {
    const dir = join(root, 'packages', folder);
    const file = join(dir, 'package.json');
    if (!existsSync(file)) continue;
    const source: unknown = JSON.parse(readFileSync(file, 'utf8'));
    const pkg = Object.assign({}, source, field(source, 'publishConfig'));
    const name = field(pkg, 'name');
    if (typeof name !== 'string' || field(pkg, 'private') === true) continue;
    const exports = field(pkg, 'exports');
    const paths = Object.entries(exports ?? {});
    const hasMain = ['exports', 'main', 'types', 'typings', 'typesVersions'].some((k) => k in pkg);
    if (paths.length > 0 && paths.every(([path]) => /^\.(?:\/|$)/.test(path)))
      out.set(
        name,
        paths.map(([path, target]) => publishedEntry(name + path.slice(1), target, dir)),
      );
    else if (!hasMain && 'bin' in pkg && !typedBeside(join(dir, 'index.js'))) out.set(name, []);
    else out.set(name, [{ entry: name, conditions: ['unread'], unread: true }]);
  }
  return out;
}

const named = (entry: string, name: string, text: string): SurfaceExport => ({
  entry,
  name,
  decls: [{ text, outside: [], shown: text }],
});

/** The package and its entry points themselves, so that one without types, or whose file exports nothing, can't go unnoticed. */
export const presence = (name: string, entries: readonly PublishedEntry[]): SurfaceExport[] => [
  named(name, 'the package', `package ${name}`),
  ...entries.map((e) =>
    named(e.entry, 'the entry point', `entry point ${e.entry} (${e.conditions.join(', ')})`),
  ),
];

/** Published package name → what its entry points export, and why that may be incomplete. */
export function surfaces(root: string): {
  packages: Map<string, SurfaceExport[]>;
  errors: readonly string[];
} {
  const entries = publishedEntries(root);
  const all = [...entries.values()].flat();
  const typed = all.flatMap(({ entry, types }) => (types ? [{ entry, file: types }] : []));
  const { exports, errors } = readSurface(typed, root);
  const packages = new Map(
    [...entries].map(([name, own]) => {
      const files = new Set(own.map((e) => e.entry));
      return [name, [...presence(name, own), ...exports.filter((e) => files.has(e.entry))]];
    }),
  );
  const unread = all
    .filter((e) => e.unread)
    .map((e) => `${e.entry}: this check can't read how its package.json declares it. ${SHAPES}`);
  return { packages, errors: [...unread, ...errors] };
}

/** The names a package exports, from any entry point: not what this check adds, whose names have a space. */
export const namesOf = (exports: readonly SurfaceExport[]): Set<string> =>
  new Set(exports.map((e) => e.name).filter((n) => !n.includes(' ') && n !== 'default'));

/** What changed in one package: the exports, as `entry: name`, and the declarations behind them. */
export type SurfaceChange = { exports: string[]; added: string[]; removed: string[] };

/** Each export's declarations, by `entry: name`. Several share a name only when they declare modules or globals. */
function meanings(exports: readonly SurfaceExport[]): Map<string, (readonly SurfaceDecl[])[]> {
  const out = new Map<string, (readonly SurfaceDecl[])[]>();
  for (const e of exports) {
    const key = `${e.entry}: ${e.name}`;
    out.set(key, [...(out.get(key) ?? []), e.decls]);
  }
  return out;
}

type Meaning = readonly (readonly SurfaceDecl[])[];
const sameAll = (a: readonly SurfaceDecl[], b: readonly SurfaceDecl[]): boolean =>
  a.length === b.length &&
  a.every((d, i) => {
    const other = b[i];
    return other !== undefined && sameDecl(d, other);
  });
const within = (a: Meaning, b: Meaning): boolean => a.every((x) => b.some((y) => sameAll(x, y)));
const same = (a: Meaning = [], b: Meaning = []): boolean =>
  a.length > 0 && b.length > 0 && within(a, b) && within(b, a);

/** A declaration's text with what each name from elsewhere means, for a report. */
function spelled(d: SurfaceDecl): string {
  let i = 0;
  return d.text.replace(/«»/g, () => `«${d.outside[i++]?.[0] ?? ''}»`);
}

type Equal = (a: SurfaceDecl, b: SurfaceDecl) => boolean;
/** The declarations of `from` that `other` has no equal of, as `show` writes them. */
const only = (
  from: readonly SurfaceDecl[],
  other: readonly SurfaceDecl[],
  show: (d: SurfaceDecl) => string,
  equal: Equal,
): string[] => [...new Set(from.filter((d) => !other.some((o) => equal(d, o))).map(show))];

/** Compares a package's exports before and now. `undefined` when they mean the same. */
export function compareSurfaces(
  before: readonly SurfaceExport[],
  now: readonly SurfaceExport[],
): SurfaceChange | undefined {
  const [was, is] = [meanings(before), meanings(now)];
  const changed = new Set(
    [...was.keys(), ...is.keys()].filter((k) => !same(was.get(k), is.get(k))),
  );
  if (changed.size === 0) return undefined;
  const pick = (from: ReadonlyMap<string, Meaning>): SurfaceDecl[] =>
    [...changed].flatMap((k) => (from.get(k) ?? []).flat());
  const [old, next] = [pick(was), pick(is)];
  const diff = (show: (d: SurfaceDecl) => string, equal: Equal): SurfaceChange => ({
    exports: [...changed].map(
      (k) => `${k}${was.has(k) ? '' : ' (new)'}${is.has(k) ? '' : ' (gone)'}`,
    ),
    added: only(next, old, show, equal),
    removed: only(old, next, show, equal),
  });
  const shown = diff(
    (d) => d.shown,
    (a, b) => a.shown === b.shown,
  );
  // A name that means another type now can leave every text as it was.
  return shown.added.length + shown.removed.length > 0 ? shown : diff(spelled, sameDecl);
}

/** The packages whose exports changed. `gone`: no longer published, so every export is gone with it. */
export function changedPackages(
  before: ReadonlyMap<string, readonly SurfaceExport[]>,
  now: ReadonlyMap<string, readonly SurfaceExport[]>,
): (SurfaceChange & { name: string; gone: boolean })[] {
  return [...new Set([...before.keys(), ...now.keys()])].flatMap((name) => {
    const change = compareSurfaces(before.get(name) ?? [], now.get(name) ?? []);
    return change ? [{ name, gone: !now.has(name), ...change }] : [];
  });
}
