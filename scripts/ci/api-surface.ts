// The API check's comparison (scripts/ci/api-check.ts): what each published
// package's declarations export, on the PR and on its base. Exports are compared
// by what their declarations mean, never by file or by private name
// (`readSurface` in scripts/docs/read-api.ts), so moving a type changes nothing
// and an export whose type becomes another of the same name is a change.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { AMBIENT, readSurface, type EntryFile, type SurfaceExport } from '../docs/read-api.ts';

const field = (v: unknown, k: string): unknown =>
  typeof v === 'object' && v !== null ? Reflect.get(v, k) : undefined;

/** Every published entry point with types, by package: `dist` ones and hand-written ones (`@isoloop/vite/client`). */
export function typedEntries(root: string): Map<string, EntryFile[]> {
  const out = new Map<string, EntryFile[]>();
  for (const dir of readdirSync(join(root, 'packages'))) {
    const file = join(root, 'packages', dir, 'package.json');
    if (!existsSync(file)) continue;
    const pkg: unknown = JSON.parse(readFileSync(file, 'utf8'));
    const name = field(pkg, 'name');
    if (typeof name !== 'string' || field(pkg, 'private') === true) continue;
    const exports = field(field(pkg, 'publishConfig'), 'exports') ?? field(pkg, 'exports') ?? {};
    out.set(
      name,
      Object.entries(exports).flatMap(([path, target]) => {
        const types = field(target, 'types');
        return typeof types === 'string'
          ? [{ entry: name + path.slice(1), file: join(root, 'packages', dir, types) }]
          : [];
      }),
    );
  }
  return out;
}

/** Published package name → what its entry points export. */
export function surfaces(root: string): Map<string, SurfaceExport[]> {
  const entries = typedEntries(root);
  const read = readSurface([...entries.values()].flat(), root);
  return new Map(
    [...entries].map(([name, files]) => {
      const own = new Set(files.map((f) => f.entry));
      return [name, read.filter((e) => own.has(e.entry))];
    }),
  );
}

/** The names a package exports, from any entry point. */
export const namesOf = (exports: readonly SurfaceExport[]): Set<string> =>
  new Set(exports.map((e) => e.name).filter((n) => n !== AMBIENT && n !== 'default'));

/** What changed in one package: the exports, as `entry: name`, and the declarations behind them. */
export type SurfaceChange = { exports: string[]; added: string[]; removed: string[] };

/** Each export's declarations as one text, by `entry: name`. Several share a name only when they declare modules or globals. */
function meanings(exports: readonly SurfaceExport[]): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const e of exports) {
    const key = `${e.entry}: ${e.name}`;
    out.set(key, (out.get(key) ?? new Set()).add(e.decls.map((d) => d.text).join('\n')));
  }
  return out;
}

const same = (a: ReadonlySet<string>, b: ReadonlySet<string> | undefined): boolean =>
  b !== undefined && a.size === b.size && [...a].every((x) => b.has(x));

/** Compares a package's exports before and now. `undefined` when they mean the same. */
export function compareSurfaces(
  before: readonly SurfaceExport[],
  now: readonly SurfaceExport[],
): SurfaceChange | undefined {
  const [was, is] = [meanings(before), meanings(now)];
  const changed = new Set(
    [...was.keys(), ...is.keys()].filter((k) => !same(was.get(k) ?? new Set(), is.get(k))),
  );
  if (changed.size === 0) return undefined;
  const pick = (from: readonly SurfaceExport[], as: 'shown' | 'text'): Set<string> =>
    new Set(
      from
        .filter((e) => changed.has(`${e.entry}: ${e.name}`))
        .flatMap((e) => e.decls.map((d) => d[as])),
    );
  const diff = (as: 'shown' | 'text'): SurfaceChange => {
    const [old, next] = [pick(before, as), pick(now, as)];
    return {
      exports: [...changed].map(
        (k) => `${k}${was.has(k) ? '' : ' (new)'}${is.has(k) ? '' : ' (gone)'}`,
      ),
      added: [...next].filter((t) => !old.has(t)),
      removed: [...old].filter((t) => !next.has(t)),
    };
  };
  const shown = diff('shown');
  // A name that means another type now can leave every text as it was.
  return shown.added.length + shown.removed.length > 0 ? shown : diff('text');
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
