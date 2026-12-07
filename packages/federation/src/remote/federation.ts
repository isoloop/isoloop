/*
 * The only file that imports `@module-federation/runtime` (ADR 0027, point 9).
 * Everything else talks to `Federation`, so a runtime bump that changes its
 * API changes this file, and the conformance suite says whether it still
 * behaves.
 */
import { createInstance, type ModuleFederation } from '@module-federation/runtime';

/** One module the loader entry provides to the remotes. */
export type Provided = {
  version: string;
  singleton: boolean;
  import: () => Promise<unknown>;
};

/** A remote's entry that isn't an ES module with `init` and `get`. */
export class NotEsmEntry extends Error {
  override name = 'NotEsmEntry';
}

/** What the rest of the package needs from a federation runtime. */
export type Federation = {
  /** Adds a remote; a name already added keeps its first entry. */
  register(name: string, entry: string): void;
  /** The exposed module `./<expose>` of `remote`, as `import()` would give it. */
  load(remote: string, expose: string): Promise<unknown>;
  /**
   * The shared modules in the share scope that the loader entry doesn't
   * provide: each came with a remote's own copy.
   */
  unprovided(): string[];
};

let instances = 0;

/** A federation instance over `@module-federation/runtime`. */
export function createFederation(provided: Readonly<Record<string, Provided>>): Federation {
  // Unique per instance, so a second loader in one worker (two schemes on two
  // loader modules) doesn't take over the first one's share scope.
  const name = `isoloop-mf-${++instances}`;
  const shared: Record<
    string,
    {
      version: string;
      get: () => Promise<() => unknown>;
      shareConfig: { singleton: boolean; requiredVersion: false };
    }
  > = {};
  for (const [pkg, p] of Object.entries(provided)) {
    shared[pkg] = {
      version: p.version,
      get: async () => {
        const mod = await p.import();
        return () => mod;
      },
      shareConfig: { singleton: p.singleton, requiredVersion: false },
    };
  }
  const mf: ModuleFederation = createInstance({
    name,
    remotes: [],
    shared,
    // Our shared modules are registered `loaded-first`, so a remote's own copy
    // of the same version never replaces them in the share scope; otherwise
    // the runtime lets the remote whose name sorts later win.
    shareStrategy: 'loaded-first',
    plugins: [
      {
        name: 'isoloop-esm-entry',
        // We import the entry ourselves: the runtime's own browser path would
        // add a <script> tag for a non-ESM entry, which fails in a worker with
        // a message about `document` (the first M9 spike).
        async loadEntry({ remoteInfo }) {
          const mod: unknown = await import(/* @vite-ignore */ remoteInfo.entry);
          if (!isContainer(mod)) throw new NotEsmEntry();
          return mod;
        },
      },
    ],
  });
  const names = new Set<string>();

  return {
    register(remote, entry) {
      if (names.has(remote)) return;
      names.add(remote);
      mf.registerRemotes([{ name: remote, entry, type: 'module' }]);
    },
    async load(remote, expose) {
      const mod = await mf.loadRemote<unknown>(`${remote}/${expose}`);
      if (mod === null || mod === undefined)
        throw new Error(`the remote returned nothing for ./${expose}`);
      return mod;
    },
    unprovided() {
      const out = new Set<string>();
      for (const scope of Object.values(mf.shareScopeMap)) {
        for (const pkg of Object.keys(scope)) if (!Object.hasOwn(provided, pkg)) out.add(pkg);
      }
      return [...out];
    },
  };
}

/** A remote's container: what an ESM `remoteEntry.js` exports. */
type Container = {
  init: (...args: unknown[]) => Promise<void> | void;
  get: (id: string) => () => Promise<unknown>;
};

function isContainer(v: unknown): v is Container {
  if (typeof v !== 'object' || v === null) return false;
  return (
    typeof Reflect.get(v, 'init') === 'function' && typeof Reflect.get(v, 'get') === 'function'
  );
}
