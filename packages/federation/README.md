# @isoloop/federation

**Experimental.** Runs [Module Federation](https://module-federation.io/) remotes as [Isoloop](https://github.com/isoloop/isoloop) isolates: a manifest's `src: 'mf:<remote>/<expose>'` loads the remote's exposed module in the isolate's worker.

```sh
npm install @isoloop/federation@next @isoloop/host@next
```

On the page, give the kernel the `mf` scheme:

```ts
import { createKernel } from '@isoloop/host';
import { mfSource } from '@isoloop/federation';
import mfLoader from './mf-loader.ts?isolate';

const kernel = createKernel({
  workers,
  sources: {
    mf: mfSource({
      loader: mfLoader,
      remotes: { editor: { entry: 'https://editor.example.com/remoteEntry.js' } },
    }),
  },
});
kernel.spawn({ id: 'editor', src: 'mf:editor/Editor.isolate', surface });
```

In the worker, the app's loader entry provides the shared modules, so the remotes in a worker can use one copy:

```ts
// mf-loader.ts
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

- **The loader entry** is built as its own module. Under `@isoloop/vite`, `import mfLoader from './mf-loader.ts?isolate'` gives its URL; with another bundler, build it as a worker module and pass its URL.
- **Remotes need an ES module entry.** With Rsbuild, set `library: { type: 'module' }` in the Module Federation plugin and `output.module: true`; the tests build one that way. The Vite plugin emits one already. Any other entry is refused with a message naming the remote.
- **Shared modules:** give each the version the app bundles, read from its `package.json`. For a subpath such as `preact/hooks`, give the version the remote's bundler records for it: Vite records the package root's version; Rsbuild records the subpath's own `package.json` version when it has one, and the root's when it has none; a `version` set in the remote's share config overrides it. The remote's share config decides whether it takes the loader's copy. While no copy is loaded in the worker, a remote that shares the module as a singleton uses the loader's copy at an equal or newer version, whatever range its build asks for. A remote that doesn't share it as a singleton takes the loader's copy at an equal version with either bundler, at a newer version inside its range with Rsbuild only (Vite keeps its own), and keeps its own copy above its range with both. Once the loader's copy is loaded, a later singleton remote uses it even when its own is newer; once a singleton remote's own copy is loaded, a later one uses that, except an Rsbuild remote with a newer copy than a Vite remote's. A shared module the loader doesn't provide comes from the first remote that has one, and the loader says so once per module in each worker, naming the remote. When a remote brings another version of a module the loader provides, the loader names both versions and the remote and says whether the remote took the loader's copy. When two remotes load at the same moment, these messages can't tell which one brought the module, so they say "a remote". When another load may have taken the loader's copy, they say that the loader can't tell which copy the remote uses. Some remotes built with Vite run their own copy even when they use the loader's; the guide lists which builds.
- **One federation instance per worker.** A pool's members share it and its shared modules.
- **Isolates only.** `mf:` loads a remote's exposed module as an isolate. On the main thread, use the federation runtime's own `loadRemote`.
- **CSP:** the remotes' origins go in `script-src`, `connect-src` and `worker-src`, sent as a header, since a worker doesn't get a page's meta policy.

`createRemoteLoader` from `@isoloop/federation/loader` is the package's interface over `@module-federation/runtime` (a pinned dependency), for loading remotes in code of your own in a worker.

## Learn more

- [Source schemes and Module Federation](https://isoloop.dev/docs/module-federation/)
- [API reference](https://isoloop.dev/docs/api/federation/)
