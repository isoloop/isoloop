/*
 * The only file that imports `@module-federation/runtime` (ADR 0027, point 9).
 * Everything else talks to `Federation`, so a runtime bump that changes its
 * API changes this file, and the conformance suite says whether it still
 * behaves.
 */
import { createInstance, type ModuleFederation } from '@module-federation/runtime';

/**
 * One module the loader entry provides to the remotes. The loader registers
 * its copies as singletons; whether a remote takes one is decided by the
 * remote's own share config.
 */
export type Provided = {
  version: string;
  import: () => Promise<unknown>;
};

/** One copy of a module in the share scope. */
export type ScopeEntry = {
  pkg: string;
  version: string;
  /** The runtime's own object for the copy: the one thing about it that never changes. */
  copy: object;
  /** Whether its registrant shares it as a singleton. */
  singleton: boolean;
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
   * Every copy in the share scopes of this realm's instances: the loaders',
   * and those the remotes brought. The runtime passes copies between
   * instances, so one instance's map alone can gain another's.
   */
  scope(): ScopeEntry[];
  /** The provided modules a remote has asked for the loader's copy of, unless it failed to load. */
  taken(): ReadonlySet<string>;
  /**
   * The build names of the remotes that the runtime recorded as using the
   * loader's copy of `pkg`. A remote's own runtime writes it, once it has the
   * copy, so a remote built without one is never listed.
   */
  usersOf(pkg: string): ReadonlySet<string>;
  /** The build names of the remotes, and of the loaders, with a runtime in this realm. */
  runtimes(): ReadonlySet<string>;
  /** Whether this entry has run, so its remote's copies may be in the scope. */
  entered(entry: string): boolean;
};

let instances = 0;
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
  const taken = new Set<string>();
  const entered = new Set<string>();
  for (const [pkg, p] of Object.entries(provided)) {
    shared[pkg] = {
      version: p.version,
      get: async () => {
        taken.add(pkg);
        try {
          const mod = await p.import();
          return () => mod;
        } catch (err) {
          // Nobody got it, and a singleton built with Vite then uses its own.
          taken.delete(pkg);
          throw err;
        }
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
          entered.add(remoteInfo.entry);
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
    scope() {
      const out: ScopeEntry[] = [];
      for (const scope of [...all].flatMap((m) => Object.values(m.shareScopeMap))) {
        for (const [pkg, versions] of Object.entries(scope)) {
          for (const [version, s] of Object.entries(versions))
            out.push({ pkg, version, copy: s, singleton: Boolean(s.shareConfig?.singleton) });
        }
      }
      return out;
    },
    taken: () => taken,
    usersOf(pkg) {
      const get = shared[pkg]?.get;
      const out = new Set<string>();
      if (get === undefined) return out;
      for (const scope of Object.values(mf.shareScopeMap)) {
        for (const s of Object.values(scope[pkg] ?? {}))
          if (s.get === get) for (const user of s.useIn ?? []) out.add(user);
      }
      return out;
    },
    runtimes() {
      // The runtimes' own list, which every one of them adds itself to. It's a
      // global that isn't in the runtime's types.
      const realm: unknown = Reflect.get(globalThis, '__FEDERATION__');
      const list: unknown = isObject(realm) ? Reflect.get(realm, '__INSTANCES__') : undefined;
      const out = new Set<string>();
      for (const one of Array.isArray(list) ? list : [])
        if (isObject(one)) out.add(String(Reflect.get(one, 'name')));
      return out;
    },
    entered: (entry) => entered.has(entry),
  };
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
