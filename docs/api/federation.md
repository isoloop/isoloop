# @isoloop/federation

Module Federation remotes as isolates: `mfSource` for the kernel, and `defineMfLoader` and `createRemoteLoader` for the worker.

## `@isoloop/federation`

### `mfSource`

**Experimental.**

The `mf` source scheme for `KernelConfig.sources`: a manifest's
`src: 'mf:<remote>/<expose>'` then loads the remote's exposed module
(`./<expose>`) in the isolate's worker, through the app's loader entry.

Each remote's `entry` is resolved against the document, so the worker gets
an absolute URL, and the inspection feed shows it as an `mf:` isolate's
source. The entry must be an ES module (`library: { type: 'module' }`
in the remote's build); the loader refuses any other, naming the remote.

```ts nocheck
function mfSource(o: MfSourceOptions): SourceScheme;
```

| Parameter | Description |
| --- | --- |
| `o` | The loader entry's URL and the remotes. |

**Returns:** The scheme's config, for `sources: { mf: mfSource(...) }`.

**Throws:**
- {TypeError} When a remote's name has a `/` or is empty, or an entry is missing or isn't a URL.

**Example:**

```ts
import { createKernel } from '@isoloop/host';
import { mfSource } from '@isoloop/federation';
import mfLoader from './mf-loader.ts?isolate';

const app = createKernel({
  workers,
  sources: {
    mf: mfSource({
      loader: mfLoader,
      remotes: { engine: { entry: 'https://engine.example.com/remoteEntry.js' } },
    }),
  },
});
app.spawn({ id: 'engine', src: 'mf:engine/Engine.isolate' });
```

**Guides:** [Source schemes and Module Federation](../guide/module-federation.md).

### `MfRemote`

**Experimental.**

One remote: where its entry is.

```ts nocheck
type MfRemote = {
  entry: string;
};
```

| Field | Description |
| --- | --- |
| `entry` | The URL of the remote's `remoteEntry.js`, which must be an ES module. `mfSource` resolves a relative URL against the document. |

### `MfRemotes`

**Experimental.**

Remotes by the name a `src` uses (`mf:<name>/<expose>`).

```ts nocheck
type MfRemotes = Readonly<Record<string, MfRemote>>;
```

### `MfSourceOptions`

**Experimental.**

The options of `mfSource`: the app's loader entry, and the remotes its
isolates may load.

```ts nocheck
type MfSourceOptions = {
  loader: string;
  remotes: MfRemotes;
};
```

| Field | Description |
| --- | --- |
| `loader` | The URL of the app's loader entry, the module whose default export is `defineMfLoader(...)`. Under `@isoloop/vite`, `import mfLoader from './mf-loader.ts?isolate'` gives it; with another bundler, build that module as a worker module and pass its URL. |
| `remotes` | The remotes, by the name a `src` uses: `mf:<name>/<expose>`. |

## `@isoloop/federation/loader`

### `createRemoteLoader`

**Experimental.**

A loader for Module Federation remotes over `@module-federation/runtime`,
with one federation instance. `defineMfLoader` makes one per worker; use
this directly to load remotes from code of your own in a worker.

```ts nocheck
function createRemoteLoader(o: RemoteLoaderOptions): RemoteLoader;
```

| Parameter | Description |
| --- | --- |
| `o` | The remotes, the shared modules, and where its messages go. |

**Returns:** The loader.

**Throws:**
- {TypeError} When a remote's name or entry is malformed, or a shared module has no `version` or `import`.

**Example:**

```ts
import { version } from 'react/package.json';

const remotes = createRemoteLoader({
  remotes: { engine: { entry: 'https://engine.example.com/remoteEntry.js' } },
  shared: { react: { version, import: () => import('react') } },
});
const mod = await remotes.load('engine/Engine');
```

**Guides:** [Source schemes and Module Federation](../guide/module-federation.md).

### `defineMfLoader`

**Experimental.**

The `mf` scheme's loader, as the default export of the app's loader entry,
built as a worker module. Its first load makes the worker's federation
instance, with the shared modules given here.

```ts nocheck
function defineMfLoader(o?: MfLoaderOptions): MfLoader;
```

| Parameter | Description |
| --- | --- |
| `o` | The shared modules, and where its messages go. |

**Returns:** The loader, to export as the module's default.

**Example:**

```ts
// mf-loader.ts, given to mfSource as `import mfLoader from './mf-loader.ts?isolate'`
import { defineMfLoader } from '@isoloop/federation/loader';
import { version } from 'react/package.json'; // the React the app bundles

export default defineMfLoader({
  shared: {
    react: { version, import: () => import('react') },
    'react-dom': { version, import: () => import('react-dom') },
    'react-dom/client': { version, import: () => import('react-dom/client') },
    'react/jsx-runtime': { version, import: () => import('react/jsx-runtime') },
  },
});
```

**Guides:** [Source schemes and Module Federation](../guide/module-federation.md).

### `MfLoader`

**Experimental.**

What a source scheme's loader module exports by default: the runtime calls
`load(rest, data)` with the `src` after `mf:` and the scheme's data.

```ts nocheck
type MfLoader = {
  load(rest: string, data: unknown): Promise<unknown>;
};
```

| Member | Description |
| --- | --- |
| `load()` | Loads `<remote>/<expose>` from the remotes `mfSource` gave. |

### `MfLoaderOptions`

**Experimental.**

The options of `defineMfLoader`.

```ts nocheck
type MfLoaderOptions = {
  shared?: SharedModules;
  warn?: (message: string) => void;
};
```

| Field | Description |
| --- | --- |
| `shared?` | The modules the loader provides to every remote, so remotes in a worker can use one copy. A React isolate needs `react`, `react-dom`, `react-dom/client` and `react/jsx-runtime`; a Preact one `preact`, `preact/hooks` and `preact/jsx-runtime`. A remote's own share config decides whether it takes the loader's copy: while no copy is loaded in the worker, one that shares a module as a singleton uses it at an equal or newer version than its own. Once the loader's copy is loaded, a later singleton remote uses it whatever its version. Default: none. |
| `warn?` | Gets a message, once per module in a worker, when a remote brings a shared module that `shared` doesn't list, or another version of one it does. It says whether the remote took the loader's copy, when the loader can tell. Default `console.warn`. |

### `MfRemote`

Re-exported from `@isoloop/federation`: see [`MfRemote`](#mfremote).

### `MfRemotes`

Re-exported from `@isoloop/federation`: see [`MfRemotes`](#mfremotes).

### `RemoteLoader`

**Experimental.**

Loads remotes' exposed modules through one federation instance.

```ts nocheck
type RemoteLoader = {
  load(id: string): Promise<unknown>;
  add(remotes: MfRemotes): void;
};
```

| Member | Description |
| --- | --- |
| `load()` | The exposed module `./<expose>` of `<remote>`, as `import()` would give it. Each remote's entry is imported and initialised once. |
| `add()` | Adds remotes. A name already known keeps its entry, and giving it another one throws. |

### `RemoteLoaderOptions`

**Experimental.**

The options of `createRemoteLoader`.

```ts nocheck
type RemoteLoaderOptions = {
  remotes: MfRemotes;
  shared?: SharedModules;
  warn?: (message: string) => void;
};
```

| Field | Description |
| --- | --- |
| `remotes` | The remotes it may load, by name. |
| `shared?` | The modules it provides to every remote. Default: none. |
| `warn?` | Gets a message, once per module, when a remote brings a shared module that `shared` doesn't list, or another version of one it does. It says whether the remote took the loader's copy, when the loader can tell. Default `console.warn`. |

### `SharedModule`

**Experimental.**

One module the loader entry hands to the remotes in place of their own
copies. The loader registers it as a singleton, which decides nothing for
the remotes: each remote's own share config does. While no copy of the
module is loaded in the worker, a remote that shares it as a singleton uses
the loader's at an equal or newer version than its own. One that doesn't
takes it at an equal version with either bundler, at a newer version inside
its range with Rsbuild only, and keeps its own above its range. Once the
loader's copy is loaded, a later singleton remote uses it whatever its
version. After a remote loaded its own copy, a later one may use that one.

```ts nocheck
type SharedModule = {
  version: string;
  import: () => Promise<unknown>;
};
```

| Field | Description |
| --- | --- |
| `version` | The module's version, as the remotes' builds read it from its `package.json`: give the one the app bundles, such as `import { version } from 'react/package.json'`. For a subpath such as `preact/hooks`, give the version the remote's bundler records for it: Vite records the package root's version; Rsbuild records the subpath's own `package.json` version when it has one, and the root's when it has none; a `version` set in the remote's share config overrides it. |
| `import` | Imports the module: `() => import('react')`. |

### `SharedModules`

**Experimental.**

Shared modules by package name, as the remotes' builds list them in
`shared` (`react`, `react-dom/client`, …).

```ts nocheck
type SharedModules = Readonly<Record<string, SharedModule>>;
```

<!-- Generated by scripts/docs/api.ts from the published types. Do not edit: run `pnpm docs:api`. -->
