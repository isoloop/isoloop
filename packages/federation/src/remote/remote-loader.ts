/*
 * `createRemoteLoader` (ADR 0027, point 9): our own interface over the
 * federation runtime. It loads `<remote>/<expose>`, provides the loader
 * entry's shared modules, refuses entries that aren't ESM, names the remote,
 * the expose and the entry when a load fails, and warns once per module a
 * remote brings itself because the loader doesn't provide it.
 */
import { createFederation, NotEsmEntry, type Provided } from './federation';
import { checkRemotes, splitId, type MfRemotes } from './remotes';

/**
 * One module the loader entry hands to the remotes in place of their own
 * copies.
 * @experimental
 */
export type SharedModule = {
  /**
   * The module's version, as the remotes' builds read it from its
   * `package.json`. A remote takes the highest version in the share scope, so
   * give the one the app bundles, for example
   * `import { version } from 'react/package.json'`.
   */
  version: string;
  /** Imports the module: `() => import('react')`. */
  import: () => Promise<unknown>;
  /** Whether every remote gets this one copy. Default `true`. */
  singleton?: boolean;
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
   * Called once per shared module a remote brings itself because `shared`
   * doesn't list it, with a message naming the module and the remote.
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

/**
 * A loader for Module Federation remotes over `@module-federation/runtime`,
 * with one federation instance. `defineMfLoader` makes one per worker; use
 * this directly to load remotes outside an isolate's `src`.
 *
 * @param o The remotes, the shared modules, and where warnings go.
 * @returns The loader.
 * @throws {TypeError} When a remote's name or entry is malformed.
 * @example
 * ```ts
 * const remotes = createRemoteLoader({
 *   remotes: { engine: { entry: 'https://engine.example.com/remoteEntry.js' } },
 *   shared: { react: { version: '19.3.1', import: () => import('react') } },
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
    provided[pkg] = { version: s.version, import: s.import, singleton: s.singleton ?? true };
  }
  const warn = o.warn ?? ((m: string) => console.warn(m));
  const federation = createFederation(provided);
  const entries = new Map<string, string>();
  const warned = new Set<string>();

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
      // A module first seen in the share scope after this load came with this
      // remote: the first remote that has it (ADR 0027, point 5).
      for (const pkg of federation.unprovided()) {
        if (warned.has(pkg)) continue;
        warned.add(pkg);
        warn(
          `mf: the loader doesn't provide the shared module "${pkg}", so it comes from remote "${remote}"; add it to defineMfLoader's shared to load it once per worker`,
        );
      }
      return mod;
    },
  };
}
