/*
 * `createRemoteLoader` (ADR 0027, point 9): our own interface over the
 * federation runtime. It loads `<remote>/<expose>`, provides the loader
 * entry's shared modules, refuses entries that aren't ESM, and names the
 * remote, the expose and the entry when a load fails. It says, once per
 * module, which builds in the worker share a module the loader doesn't
 * provide, or another version of one it does.
 */
import { createFederation, NotEsmEntry, type Provided, type Share } from './federation';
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
   * Gets a message, once per module, when a remote shares a module that
   * `shared` doesn't list, or another version of one it does. It names a
   * remote by the `name` in its own federation config, or as "a remote" when
   * it has none to read. Default `console.warn`.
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

const nameOf = (s: Share): string => (s.by === undefined ? 'a remote' : JSON.stringify(s.by));
const unique = (texts: readonly string[]): string[] => [...new Set(texts)];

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
   * Says, once per module, which builds share a module that the loader doesn't
   * provide, or another version of one it does. It doesn't say which copy a
   * remote uses: the loader can't always know (ADR 0027, point 15).
   */
  const tell = (): void => {
    const others = federation.shares().filter((s) => s.version !== provided[s.pkg]?.version);
    for (const pkg of new Set(others.map((s) => s.pkg))) {
      if (told.has(pkg)) continue;
      told.add(pkg);
      const mine = provided[pkg]?.version;
      const shares = others.filter((s) => s.pkg === pkg);
      warn(
        mine === undefined
          ? `mf: the loader doesn't provide "${pkg}", shared by ${unique(shares.map(nameOf)).join(' and ')}; add it to defineMfLoader's shared`
          : `mf: the loader provides "${pkg}" ${mine}, but ${unique(shares.map((s) => `${nameOf(s)} shares ${s.version}`)).join(', ')}`,
      );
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
      }
      tell();
      return mod;
    },
  };
}
