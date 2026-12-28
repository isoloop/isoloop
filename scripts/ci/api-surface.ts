// The API check's comparison (scripts/ci/api-check.ts): what each published
// package's declarations export, on the PR and on its base. Exports are compared
// by what their declarations mean, never by file or by private name
// (`readSurface` in scripts/docs/read-surface.ts), so moving a type changes nothing
// and an export whose type becomes another of the same name is a change.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { EntryFile } from '../docs/read-api.ts';
import {
  readSurface,
  sameDecl,
  type SurfaceDecl,
  type SurfaceExport,
} from '../docs/read-surface.ts';

const field = (v: unknown, k: string): unknown =>
  typeof v === 'object' && v !== null ? Reflect.get(v, k) : undefined;

/** One published entry point: the conditions it can be imported under, and its declaration files. One without types, such as a worker's script, has none. */
export type PublishedEntry = { entry: string; conditions: string[]; types: EntryFile[] };

/** A file an `exports` target names, and the conditions that lead to it. */
type Target = { path: string[]; file: string };

/** The files an `exports` target names, each with the conditions that lead to it. */
function targets(target: unknown, path: readonly string[] = []): Target[] {
  if (typeof target === 'string') return [{ path: [...path], file: target }];
  if (Array.isArray(target)) return target.flatMap((t) => targets(t, path));
  return Object.entries(target ?? {}).flatMap(([k, t]) => targets(t, [...path, k]));
}

function publishedEntry(entry: string, target: unknown, dir: string): PublishedEntry {
  const files = targets(target);
  const typed = files.filter((f) => f.path.at(-1) === 'types');
  return {
    entry,
    conditions: files.map((f) => f.path.join('.') || 'default'),
    types: typed.map((f) => ({
      // Two builds can each have types of their own.
      entry: typed.length > 1 ? `${entry} (${f.path.join('.')})` : entry,
      file: join(dir, f.file),
    })),
  };
}

/** A published package: its folder and each path of its `exports`, or `undefined` without any. `get` reads a field as published. */
type Published = {
  name: string;
  dir: string;
  exports: [path: string, target: unknown][] | undefined;
  get: (k: string) => unknown;
};

function publishedPackages(root: string): Published[] {
  const out: Published[] = [];
  for (const name of readdirSync(join(root, 'packages'))) {
    const dir = join(root, 'packages', name);
    const file = join(dir, 'package.json');
    if (!existsSync(file)) continue;
    const pkg: unknown = JSON.parse(readFileSync(file, 'utf8'));
    const as = field(pkg, 'name');
    if (typeof as !== 'string' || field(pkg, 'private') === true) continue;
    const get = (k: string): unknown => field(field(pkg, 'publishConfig'), k) ?? field(pkg, k);
    const exports = get('exports');
    const paths = Object.entries(exports ?? {});
    // `exports` can be the main entry point's target itself.
    const byPath = paths.every(([p]) => p.startsWith('.'));
    out.push({
      name: as,
      dir,
      exports: exports === undefined ? undefined : byPath ? paths : [['.', exports]],
      get,
    });
  }
  return out;
}

/** Published package name → its entry points: `dist` ones and hand-written ones (`@isoloop/vite/client`). */
export const publishedEntries = (root: string): Map<string, PublishedEntry[]> =>
  new Map(
    publishedPackages(root).map(({ name, dir, exports = [] }) => [
      name,
      // A path set to `null` is closed.
      exports
        .map(([path, target]) => publishedEntry(name + path.slice(1), target, dir))
        .filter((e) => e.conditions.length > 0),
    ]),
  );

/** Whether TypeScript finds declarations through a JS file: `x.d.ts` next to `x.js` or `x`. Not one that `exports` names, which is read or an error itself. */
const typedBeside = (dir: string, file: string, named: readonly string[] = []): boolean => {
  const types = file.replace(/(?:\.([mc]?)jsx?)?$/, '.d.$1ts');
  return !named.includes(join(dir, types)) && existsSync(join(dir, types));
};

/** Why TypeScript may read types from a target where `publishedEntry` reads none. */
function unreadTarget(t: Target, dir: string, named: readonly string[]): string | undefined {
  if (t.path.at(-1) === 'types') return undefined;
  const condition = t.path.find((p) => /^types(?:@|$)/.test(p));
  if (condition) return `types under \`${t.path.join('.')}\``;
  if (/\.[mc]?tsx?$/.test(t.file)) return `${t.file} without a \`types\` condition`;
  if (/\*(?:\.[mc]?jsx?)?$/.test(t.file)) return `the pattern ${t.file}`;
  return typedBeside(dir, t.file, named) ? `the types next to ${t.file}` : undefined;
}

/** The types packages declare in a way this check doesn't read. They are errors: a change in them would go unnoticed. */
export function unreadTypes(root: string): string[] {
  return publishedPackages(root).flatMap(({ name, dir, exports, get }) => {
    const found = (exports ?? []).flatMap(([path, target]) => {
      const files = targets(target);
      const named = files.map((t) => join(dir, t.file));
      return files.map((t) => [name + path.slice(1), unreadTarget(t, dir, named)] as const);
    });
    if (!exports) {
      const main = get('main') ?? 'index.js';
      const by = ['types', 'typings', 'typesVersions'].find((k) => get(k) !== undefined);
      if (by) found.push([name, `\`${by}\` without \`exports\``]);
      else if (typeof main === 'string' && typedBeside(dir, main))
        found.push([name, `the types next to ${main}`]);
    }
    return found.flatMap(([entry, why]) => (why ? [`${entry}: can't compare ${why}`] : []));
  });
}

const named = (entry: string, name: string, text: string): SurfaceExport => ({
  entry,
  name,
  decls: [{ text, outside: [], shown: text }],
});

/** The package and its entry points themselves, so that one without types, or whose file exports nothing, can't go unnoticed. */
export const presence = (name: string, entries: readonly PublishedEntry[]): SurfaceExport[] => [
  named(name, 'the package', `package ${name}`),
  ...entries.map((e) => {
    const conditions = [...new Set(e.conditions)];
    conditions.sort();
    return named(e.entry, 'the entry point', `entry point ${e.entry} (${conditions.join(', ')})`);
  }),
];

/** Published package name → what its entry points export, and why that may be incomplete. */
export function surfaces(root: string): {
  packages: Map<string, SurfaceExport[]>;
  errors: readonly string[];
} {
  const entries = publishedEntries(root);
  const typed = [...entries.values()].flat().flatMap((e) => e.types);
  const { exports, errors } = readSurface(typed, root);
  const packages = new Map(
    [...entries].map(([name, own]) => {
      const files = new Set(own.flatMap((e) => e.types.map((t) => t.entry)));
      return [name, [...presence(name, own), ...exports.filter((e) => files.has(e.entry))]];
    }),
  );
  return { packages, errors: [...unreadTypes(root), ...errors] };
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
