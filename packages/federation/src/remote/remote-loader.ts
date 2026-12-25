/*
 * `createRemoteLoader` (ADR 0027, point 9): our own interface over the
 * federation runtime. It loads `<remote>/<expose>`, provides the loader
 * entry's shared modules, refuses entries that aren't ESM, and names the
 * remote, the expose and the entry when a load fails. It says, once per
 * module, when a remote brought a shared module the loader doesn't provide,
 * or another version of one it does.
 */
import { createFederation, NotEsmEntry, type Provided } from './federation';
import { checkRemotes, splitId, type MfRemotes } from './remotes';

/**
 * One module the loader entry hands to the remotes in place of their own
 * copies. Each remote's own share config decides whether the remote takes it.
 * The first remote loaded in a worker, when it shares the module as a
 * singleton, takes it when the loader's version is equal to or newer than its
 * own. One that doesn't share it as a singleton takes it at an equal version
 * with either bundler, at a newer version inside its range with Rsbuild only,
 * and keeps its own above its range. A later remote can get a copy that's
 * already loaded in the worker, whatever the versions.
 * @experimental
 */
export type SharedModule = {
  /**
   * The module's version, as the remotes' builds read it from its
   * `package.json`: give the one the app bundles, such as
   * `import { version } from 'react/package.json'`. For a subpath such as
   * `preact/hooks`, give the version the remote's bundler records for it:
   * Vite records the package root's version; Rsbuild records the subpath's own
   * `package.json` version when it has one, and the root's when it has none; a
   * `version` set in the remote's share config overrides it.
   */
  version: string;
  /** Imports the module: `() => import('react')`. */
  import: () => Promise<unknown>;
};

/**
 * Shared modules by package name, as the remotes' builds list them in
 * `shared` (`react`, `react-dom/client`, …).
 * @experimental
 */
export type SharedModules = Readonly<Record<string, SharedModule>>;

/**
 * The options of `createRemoteLoader`.
 * @experimental
 */
export type RemoteLoaderOptions = {
  /** The remotes it may load, by name. */
  remotes: MfRemotes;
  /** The modules it provides to every remote. Default: none. */
  shared?: SharedModules;
  /**
   * Gets a message, once per module, when a remote brings a shared module
   * that `shared` doesn't list, or another version of one it does. It says
   * whether the remote took the loader's copy, when the loader can tell.
   * Default `console.warn`.
   */
  warn?: (message: string) => void;
};

/**
 * Loads remotes' exposed modules through one federation instance.
 * @experimental
 */
export type RemoteLoader = {
  /**
   * The exposed module `./<expose>` of `<remote>`, as `import()` would give
   * it. Each remote's entry is imported and initialised once.
   *
   * @param id `<remote>/<expose>`, for example `editor/Editor.isolate`.
   * @returns The module.
   * @throws {Error} When `id` isn't `<remote>/<expose>`, names no known
   *   remote, the entry isn't an ES module, or the load fails; the message
   *   names the remote, the expose and the entry URL.
   */
  load(id: string): Promise<unknown>;
  /**
   * Adds remotes. A name already known keeps its entry, and giving it another
   * one throws.
   */
  add(remotes: MfRemotes): void;
};

const parse = (v: string): number[] | undefined =>
  /^\d+\.\d+\.\d+$/.test(v) ? v.split('.').map(Number) : undefined;

/**
 * Whether `mine` is newer or older than every one of `others`, when all are
 * plain `major.minor.patch` versions; undefined when they're mixed or any
 * isn't (a prerelease), so the message claims no order it can't show.
 */
function compare(mine: string, others: readonly string[]): 'newer' | 'older' | undefined {
  const a = parse(mine);
  if (a === undefined) return undefined;
  const sign = (b: number[]): number => {
    for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return (a[i] ?? 0) - (b[i] ?? 0);
    return 0;
  };
  const signs = others.map((o) => {
    const b = parse(o);
    return b === undefined ? 0 : sign(b);
  });
  if (signs.every((n) => n > 0)) return 'newer';
  if (signs.every((n) => n < 0)) return 'older';
  return undefined;
}

/**
 * A loader for Module Federation remotes over `@module-federation/runtime`,
 * with one federation instance. `defineMfLoader` makes one per worker; use
 * this directly to load remotes from code of your own in a worker.
 *
 * @param o The remotes, the shared modules, and where its messages go.
 * @returns The loader.
 * @throws {TypeError} When a remote's name or entry is malformed, or a shared
 *   module has no `version` or `import`.
 * @example
 * ```ts
 * import { version } from 'react/package.json';
 *
 * const remotes = createRemoteLoader({
 *   remotes: { engine: { entry: 'https://engine.example.com/remoteEntry.js' } },
 *   shared: { react: { version, import: () => import('react') } },
 * });
 * const mod = await remotes.load('engine/Engine');
 * ```
 * @experimental
 */
export function createRemoteLoader(o: RemoteLoaderOptions): RemoteLoader {
  const provided: Record<string, Provided> = {};
  for (const [pkg, s] of Object.entries(o.shared ?? {})) {
    if (typeof s.version !== 'string' || typeof s.import !== 'function')
      throw new TypeError(`createRemoteLoader: shared "${pkg}" needs \`version\` and \`import\``);
    provided[pkg] = { version: s.version, import: s.import };
  }
  const warn = o.warn ?? ((m: string) => console.warn(m));
  const federation = createFederation(provided);
  const entries = new Map<string, string>();
  const told = new Set<string>();
  // Loads in flight, and whether each overlapped another: a module that
  // appears during overlapping loads may have come with either remote.
  const active = new Set<{ overlapped: boolean }>();

  const add = (remotes: MfRemotes): void => {
    for (const [name, { entry }] of Object.entries(checkRemotes(remotes, 'createRemoteLoader'))) {
      const known = entries.get(name);
      if (known === undefined) {
        entries.set(name, entry);
        federation.register(name, entry);
      } else if (known !== entry) {
        throw new TypeError(
          `createRemoteLoader: remote "${name}" is already ${known}, not ${entry}`,
        );
      }
    }
  };
  add(o.remotes);

  /**
   * Says, once per module, what a load added to the share scope: a module the
   * loader doesn't provide, or another version of one it does, and whether the
   * remote took the loader's copy. `copies` and `runtimes` are what the realm
   * had when the load started; `alone` is whether nothing else can have added
   * to them since.
   */
  const tell = (
    copies: ReadonlySet<object>,
    runtimes: ReadonlySet<string>,
    remote: string,
    alone: boolean,
  ): void => {
    // The remote starts its own runtime, whose name the loader learns only
    // here. More than one new runtime means another remote loaded too: one
    // that this remote loads, or that an earlier remote loaded meanwhile. A
    // remote built without the runtime, or with a build name that's already in
    // use, starts none, so a runtime that another remote's code starts
    // meanwhile is taken for its own. That's a known limit.
    const [name, ...rest] = [...federation.runtimes()].filter((n) => !runtimes.has(n));
    const sure = alone && rest.length === 0;
    // A copy that is new after this load came with this remote if it was the
    // only one loading (ADR 0027, point 5).
    const from = sure ? `remote "${remote}"` : 'a remote';
    const added = federation.scope().filter((e) => !copies.has(e.copy));
    for (const pkg of new Set(added.map((e) => e.pkg))) {
      if (told.has(pkg)) continue;
      const mine = provided[pkg]?.version;
      if (mine === undefined) {
        told.add(pkg);
        warn(
          `mf: the shared module "${pkg}" came with ${from}'s own copy, since the loader doesn't provide it; add it to defineMfLoader's shared`,
        );
        continue;
      }
      const theirs = added.filter((e) => e.pkg === pkg && e.version !== mine);
      const others = [...new Set(theirs.map((e) => e.version))];
      if (others.length === 0) continue;
      told.add(pkg);
      const brought = `mf: ${from} brought "${pkg}" ${others.join(', ')}, and the loader provides ${mine};`;
      // The range claim is the singleton case's: a remote that doesn't share
      // it as a singleton is judged by the runtime on version and range.
      const singleton = theirs.some((e) => e.singleton);
      const order = singleton ? compare(mine, others) : undefined;
      // Only the runtime's record says that this remote uses the loader's
      // copy. When nobody asked for that copy, or it failed to load, no remote
      // uses it so far. A later `import()` can still take it, unless the
      // runtime kept the failure.
      const uses = !federation.taken().has(pkg)
        ? `it didn't take the loader's copy${order === 'older' ? ', which is older than its own' : ''}`
        : sure && name !== undefined && federation.usersOf(pkg).has(name)
          ? `it uses the loader's ${mine}${order === 'newer' ? ', which is newer than its own, whatever range its build asks for' : ''}`
          : `the loader can't tell which copy it uses`;
      warn(`${brought} ${uses}`);
    }
  };

  return {
    add,
    async load(id) {
      const parts = splitId(id);
      if (!parts) throw new Error(`mf: ${JSON.stringify(id)} isn't <remote>/<expose>`);
      const { remote, expose } = parts;
      const entry = entries.get(remote);
      if (entry === undefined) {
        const known = [...entries.keys()].join(', ') || 'none';
        throw new Error(`mf: no remote named "${remote}" (known: ${known})`);
      }
      const copies = new Set(federation.scope().map((e) => e.copy));
      const runtimes = federation.runtimes();
      // An entry that ran before brought its copies then, so what a later load
      // adds is from a remote that this one loads.
      const again = federation.entered(entry);
      const me = { overlapped: active.size > 0 };
      for (const other of active) other.overlapped = true;
      active.add(me);
      let mod: unknown;
      try {
        mod = await federation.load(remote, expose);
      } catch (err) {
        if (err instanceof NotEsmEntry) {
          throw new Error(
            `mf: remote "${remote}" (${entry}) isn't an ES module entry; build it with an ESM entry (library: { type: 'module' })`,
            { cause: err },
          );
        }
        const why = err instanceof Error ? err.message : String(err);
        throw new Error(
          `mf: could not load ./${expose} from remote "${remote}" (${entry}): ${why}`,
          { cause: err },
        );
      } finally {
        active.delete(me);
      }
      tell(copies, runtimes, remote, !me.overlapped && !again);
      return mod;
    },
  };
}
