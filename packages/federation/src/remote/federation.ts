/*
 * The only file that imports `@module-federation/runtime` (ADR 0027, point 9).
 * Everything else talks to `Federation`, so a runtime bump that changes its
 * API changes this file, and the conformance suite says whether it still
 * behaves.
 */
import { createInstance, getInstance, type ModuleFederation } from '@module-federation/runtime';

/**
 * One module the loader entry provides to the remotes. The loader registers
 * its copies as singletons; whether a remote takes one is decided by the
 * remote's own share config.
 */
export type Provided = {
  version: string;
  import: () => Promise<unknown>;
};

/** One version of a module that a build in this realm shares. */
export type Share = {
  pkg: string;
  version: string;
  /** The `name` in the build's federation config; undefined when the loader can't read one. */
  by: string | undefined;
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
   * What the builds in this realm share, the loaders left out. Each runtime
   * keeps the list its build gave it, so the name and the versions are read,
   * not worked out from what a load changed. A copy in the share scope that no
   * list has comes without a name, as from a container without a runtime. It
   * never throws.
   */
  shares(): Share[];
};

let instances = 0;
/** A loader's instance, also one that another bundled copy of this package made. */
const LOADER = /^isoloop-mf-\d+$/;
/** Every instance in this realm: the runtime shares copies between them. */
const all = new Set<ModuleFederation>();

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
      shareConfig: { singleton: true; requiredVersion: false };
    }
  > = {};
  for (const [pkg, p] of Object.entries(provided)) {
    shared[pkg] = {
      version: p.version,
      get: async () => {
        const mod = await p.import();
        return () => mod;
      },
      shareConfig: { singleton: true, requiredVersion: false },
    };
  }
  const mf: ModuleFederation = createInstance({
    name,
    remotes: [],
    shared,
    // Our shared modules are registered `loaded-first`, so a remote's own copy
    // of the same version never replaces them in the share scope; otherwise
    // the runtime lets the remote whose name sorts later win. The conformance
    // test "gives the remote the loader's shared module, not its own copy"
    // caught that, and gates every runtime bump on it.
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
  all.add(mf);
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
    shares() {
      const out: Share[] = [];
      const listed = new Set<string>();
      getInstance((one) => {
        // A remote bundles a runtime of its own version, so its list can have
        // another shape. What can't be read here is found in the share scope.
        quietly(() => {
          for (const [pkg, list] of Object.entries(one.options.shared)) {
            for (const { version, shareConfig } of list) {
              listed.add(`${pkg}@${version}`);
              // A loader provides its modules, and `import: false` brings no copy.
              if (LOADER.test(one.name) || Reflect.get(Object(shareConfig), 'import') === false)
                continue;
              out.push({ pkg, version, by: one.name });
            }
          }
        });
        return false;
      });
      quietly(() => {
        for (const scope of [...all].flatMap((m) => Object.values(m.shareScopeMap))) {
          for (const [pkg, versions] of Object.entries(scope)) {
            for (const version of Object.keys(versions))
              if (!listed.has(`${pkg}@${version}`)) out.push({ pkg, version, by: undefined });
          }
        }
      });
      return out.filter((s) => typeof s.version === 'string');
    },
  };
}

/** Runs `read`, and gives up on it when it throws: a message is never worth a failed load. */
function quietly(read: () => void): void {
  try {
    read();
  } catch {
    // Nothing to say then.
  }
}

const isObject = (v: unknown): v is object => typeof v === 'object' && v !== null;

/** A remote's container: what an ESM `remoteEntry.js` exports. */
type Container = {
  init: (...args: unknown[]) => Promise<void> | void;
  get: (id: string) => () => Promise<unknown>;
};

function isContainer(v: unknown): v is Container {
  if (!isObject(v)) return false;
  return (
    typeof Reflect.get(v, 'init') === 'function' && typeof Reflect.get(v, 'get') === 'function'
  );
}
