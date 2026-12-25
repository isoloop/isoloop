# Source schemes and Module Federation

This page covers source schemes, which let a manifest's `src` name code that isn't a URL, and the `mf:` scheme that runs Module Federation remotes as isolates.

## When to use it

Use a source scheme when a plain URL can't name your isolate's code. Core ships none: you register each scheme in `KernelConfig.sources`, with a loader module that turns the rest of the `src` into an isolate module.

Use `mf:` when a team builds parts with Module Federation and you want to run one as an isolate, with the containment, restart and bus an isolate has. The remote's `./Editor.isolate` is an ordinary `defineIsolate` module, so its code doesn't change. The `src` does.

Skip it when the isolate's code is yours and built with the app: a `?isolate` import gives a URL, and a URL needs no scheme ([isolates](isolates.md)). On the main thread, use the federation runtime's own `loadRemote`: `mf:` loads remotes into isolates only.

`KernelConfig.sources`, `mfSource` and `@isoloop/federation` are **experimental** and may change before 1.0.

## Source schemes

Register a scheme by name in `KernelConfig.sources`. A `src` of the form `<scheme>:<rest>` is then loaded in the worker by that scheme's loader module, which gets `rest` and the scheme's `data`.

```ts
import { createKernel } from '@isoloop/host';

const kernel = createKernel({
  workers,
  sources: {
    plugin: {
      loader: new URL('./plugin-loader.js', import.meta.url).href,
      data: { base: 'https://plugins.example.com/' },
      detail: (rest) => `plugin ${rest}`,
    },
  },
});

kernel.spawn({ id: 'chart', src: 'plugin:charts/line', surface: document.getElementById('app')! });
```

- **`loader`:** the URL of the loader module, resolved against the document. Its default export is an object with `load(rest, data)`, which returns the isolate module (or a promise of it): an object whose `default` is the isolate definition, as `import()` would give. A pool's worker imports each loader module once, and its members share it.
- **`data`:** passed to `load` as its second argument. It must survive `structuredClone`, so it carries no functions. Default: `null`.
- **`detail`:** what the [inspection feed and the devtools panel](inspection.md) show as the isolate's source, given the `rest`. It runs on the page, never in a worker. Without it, or when it throws, they show `rest` as written. **Experimental.**

A scheme name starts with a lowercase letter, then lowercase letters, digits and `-` (`/^[a-z][a-z0-9-]*$/`). `http`, `https`, `blob`, `data`, `file` and `isoloop` are reserved. `createKernel` throws `invalid_config` for a reserved or malformed name, or for `data` that doesn't survive `structuredClone`.

### What loads as a URL

A `src` loads as a URL, as it always has, when:

- its scheme is `http`, `https`, `blob`, `data` or `file`, in any letter case;
- it has no scheme, such as `./counter.js` or what a `?isolate` import gives;
- it's written `<scheme>://`, such as `chrome-extension://…`.

A registered scheme wins over these readings. Registered names are lowercase, so `MF:x` isn't `mf:x`. Any other `src` with a scheme and no `//`, such as `mff:x`, makes `spawn` throw `invalid_manifest` at once, naming the scheme, so a typo doesn't turn into a failed import in the worker.

A loader that throws or rejects fails the isolate as a failed `import(src)` does, with the same supervision.

## The loader entry

The `mf` scheme needs a loader entry: a module of your own, built to run in a worker, that gives the worker its shared modules. Its default export is `defineMfLoader(...)`.

```ts
// mf-loader.ts
import { defineMfLoader } from '@isoloop/federation/loader';
import { version } from 'preact/package.json'; // the root version, as Vite records it

export default defineMfLoader({
  shared: {
    preact: { version, import: () => import('preact') },
    'preact/hooks': { version, import: () => import('preact/hooks') },
    'preact/jsx-runtime': { version, import: () => import('preact/jsx-runtime') },
  },
});
```

On the page, give the kernel the scheme with `mfSource`, and the loader entry's URL. `@isoloop/federation` is published under npm's `next` tag, so the install line names it:

```sh
npm install @isoloop/federation@next @isoloop/host@next
```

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

kernel.spawn({ id: 'editor', src: 'mf:editor/Editor.isolate', surface: document.getElementById('app')! });
```

- **The `src`** is `mf:<remote>/<expose>`: the remote's name in `remotes`, then the name it exposes without the leading `./`. `mf:editor/Editor.isolate` loads the remote's `./Editor.isolate`. A remote's name has no `/`.
- **The loader entry's URL.** Under `@isoloop/vite`, `import mfLoader from './mf-loader.ts?isolate'` gives it. With another bundler, build the loader entry as a worker module and pass its URL as `loader`.
- **`entry`** is the URL of the remote's `remoteEntry.js`. A relative one is resolved against the document.
- **`detail`** for `mf:` is the remote's entry URL, so the devtools panel shows where each isolate's code came from.

A worker makes its federation instance on its first `mf:` load. A pool's members share it, so two members from one remote share one start-up of that remote ([diagram: an `mf:` source loads](../diagrams/mf-load.html)).

## Build a remote

A remote's exposed module is an ordinary isolate module: `export default defineIsolate(...)`. Build the remote with an **ES module entry**. A `var` entry, which is Rsbuild's default, fails in a worker, because the federation runtime mistakes the worker for a page. The loader imports the entry first and refuses one that isn't an ES module, with a message that names the remote and says how to build it.

With Vite, `@module-federation/vite` emits an ES module entry. Add `isoloop()` from `@isoloop/vite` as well. Without it, a lazy `import()` in the remote's code crashes the isolate when its chunk has imports or CSS of its own: Vite's preload helper looks for the page's `document` ([hosting](hosting.md#how-an-isolate-loads)). With `isoloop()`, the chunk loads, though CSS it imports isn't applied ([Limits](#limits)).

```ts
// vite.config.ts
import { defineConfig } from 'vite';
import { federation } from '@module-federation/vite';
import { isoloop } from '@isoloop/vite';

export default defineConfig({
  build: { target: 'esnext' },
  plugins: [
    isoloop(),
    federation({
      name: 'editor',
      filename: 'remoteEntry.js',
      exposes: { './Editor.isolate': './src/Editor.isolate.ts' },
      shared: {
        preact: { singleton: true },
        'preact/hooks': { singleton: true },
        'preact/jsx-runtime': { singleton: true },
      },
    }),
  ],
});
```

On the remote's dev and preview servers, `isoloop()` also sends its Content-Security-Policy with every response, as it does for an app ([hosting](hosting.md#content-security-policy)). The isolates that load the remote aren't governed by it: a worker gets the policy sent with its own script, not the policies of the modules it imports. A page the remote's own server shows, such as one for working on the remote alone, is governed by it. If that page needs more than the policy allows, pass `csp` a policy of your own, or `isoloop({ csp: false })` to send none.

With Rsbuild, ask for the module format twice, in the plugin and in the output:

```ts
// rsbuild.config.ts
import { defineConfig } from '@rsbuild/core';
import { pluginModuleFederation } from '@module-federation/rsbuild-plugin';

export default defineConfig({
  output: { module: true },
  plugins: [
    pluginModuleFederation({
      name: 'engine',
      filename: 'remoteEntry.js',
      library: { type: 'module' },
      exposes: { './Engine.isolate': './src/Engine.isolate.ts' },
      shared: { preact: { singleton: true } },
    }),
  ],
});
```

Keep CSS imports out of the code an Rsbuild remote exposes as an isolate. Rsbuild loads a chunk's CSS by adding a `<link>` tag to the page. A worker gets a `document` when its first isolate with a surface starts. If the worker had one when the remote's `remoteEntry.js` ran, that step crashes the isolate ([Limits](#limits)). Import the CSS as a string and pass it to `ctx.styles`: `import css from './panel.css?inline'`. CSS that other code in the remote imports doesn't affect an isolate whose own chunks have none.

List in `shared` each module the loader provides that the remote imports, so the remote asks the share scope for it instead of bundling a copy.

## Shared modules

The loader calls a module's `import` the first time a remote in the worker takes it, and every remote that takes it gets that one copy. A module the loader doesn't provide comes from the first remote that has it, and the page downloads it from that remote.

Each entry in `shared` is `{ version, import }`. `import` loads the module, such as `() => import('preact')`. `version` is the version the remotes' builds read for that module, so read it from the package's own `package.json`: `import { version } from 'preact/package.json'`. With a made-up version that's lower than the remote's, a remote's own copy wins; a singleton remote takes the loader's copy at any higher version, so a made-up version can hide a real mismatch.

For a subpath such as `preact/hooks`, give the version the remote's bundler records for it. Vite records the package root's version; Rsbuild records the subpath's own `package.json` version when it has one, and the root's when it has none; a `version` set in the remote's share config overrides it. The loader entry above uses the root's version for all three entries, which is what a Vite remote records. For an Rsbuild remote, check what its build records.

A React isolate needs these four:

```ts
import { defineMfLoader } from '@isoloop/federation/loader';
import { version } from 'react/package.json';
import { version as domVersion } from 'react-dom/package.json';

export default defineMfLoader({
  shared: {
    react: { version, import: () => import('react') },
    'react-dom': { version: domVersion, import: () => import('react-dom') },
    'react-dom/client': { version: domVersion, import: () => import('react-dom/client') },
    'react/jsx-runtime': { version, import: () => import('react/jsx-runtime') },
  },
});
```

A Preact isolate needs `preact`, `preact/hooks` and `preact/jsx-runtime`, as in the loader entry above.

### Which copy a remote uses

Keep one exact version of each shared module in the shell and in every remote, so they all use the loader's copy. The messages below tell you when a version has drifted.

When versions differ, the remote's own share config decides whether it takes the loader's copy. For the first remote loaded in a worker, the versions decide:

| The remote shares it | The loader's version | The remote uses |
| --- | --- | --- |
| As a singleton | Equal or newer than the remote's own, whatever range the remote asks for | The loader's copy |
| As a singleton | Older than the remote's own | Its own copy |
| Not as a singleton | Equal to the remote's | The loader's copy, with Vite and Rsbuild |
| Not as a singleton | Newer, within the remote's range | The loader's copy with Rsbuild, its own with Vite |
| Not as a singleton | Newer, above the range | Its own copy, with both |

### When a copy is already loaded

In a [pool](pools.md), or with `createRemoteLoader`, a later remote in the same worker can get a copy that's already loaded there:

- **The loader's copy is loaded.** A later singleton remote uses it, even when its own is newer.
- **A singleton remote's own copy is loaded.** A later singleton remote uses that copy, even when the loader's is equal to or newer than its own. The exception is an Rsbuild remote after a Vite one: when its own copy is newer than the Vite remote's, it uses its own.
- **A later remote that isn't a singleton.** Built with Vite, it uses the loaded copy in both cases, even outside its range. Built with Rsbuild, it goes by its range, as in the table.
- **In other cases there's no simple rule.** After a remote that doesn't share the module as a singleton kept its own copy, the versions and the bundlers decide. When two remotes load at the same moment, the result can vary between runs.

So a remote can run on an older version than it was built with, or on another remote's copy, and the order your isolates start in can change which.

### How many copies a worker holds

When a worker's only remote keeps its own copy, the worker holds one: the loader's isn't imported, unless your loader entry also imports the module statically. When one remote takes the loader's copy and another keeps its own, it holds two.

Some remotes built with `@module-federation/vite` (measured on 1.25.3 to 1.26.2) run their own copy even when they use the loader's, also at equal versions, so the worker holds two. The loader can't see this, and prints nothing about it. It happens when the remote's build has one of these:

- A singleton linked from outside `node_modules`, as in a monorepo, that's shared together with one of its subpaths, or with another shared singleton that has it as a peer dependency.
- A singleton with `eager: true`.
- `react` and `react-dom` as singletons, with `hostInitInjectLocation: 'entry'`.

### What the loader prints

The loader prints a message with `console.warn`, once per module in each worker. Pass `warn` to `defineMfLoader` to send it elsewhere or to silence it. It prints in every build, because a duplicated module costs as much in production.

- **A module the loader doesn't provide.** `mf: the shared module "react" came with remote "editor"'s own copy, since the loader doesn't provide it; add it to defineMfLoader's shared to load it once per worker`. Add the module to `shared`.
- **Another version of a module it does provide.** It names the remote and both versions, and says whether the remote took the loader's copy: `mf: remote "editor" brought "preact" <remote's version>, and the loader provides <loader's version>; <what the loader knows>`. The end depends on the case:
  - A singleton remote took the loader's copy, and its own is older: `it uses the loader's 10.30.0, which is newer than its own, whatever range its build asks for`. The loader's version is 10.30.0 and the remote's is 10.29.1.
  - A remote that doesn't share the module as a singleton took the loader's copy: `it uses the loader's 10.30.0`.
  - A singleton remote didn't take it, and its own is newer: `it didn't take the loader's copy, which is older than its own`.
  - Any other remote that didn't take it: `it didn't take the loader's copy`.
  - Another load may have taken the loader's copy, because it came earlier or ran at the same moment: `the loader can't tell which copy it uses, because another load may have taken the loader's 10.30.0`.

  A remote that didn't take the loader's copy uses its own or one that another remote loaded. If the code it loaded doesn't import the module, it uses none.

  Bring the two versions in step.

When two remotes load at the same moment, the message can't tell which one brought the module, so it says "a remote". After a message about a module has printed in a worker, a later remote gets none for it, even when it brings another version or uses another remote's copy.

## The Content Security Policy

A remote's code runs in your worker, so the remotes' origins go in three directives:

- **`worker-src` and `script-src`:** they're needed to load the remote. The loader imports its entry with `import()`, and the entry imports its chunks. Firefox checks a worker's static imports against `worker-src`, not `script-src`: a remote built with Vite has its entry import its own chunks statically, so without its origin in `worker-src` it fails to start on Firefox, with a message about a module that couldn't be imported and no request in the network log. Chromium and WebKit check `script-src` for both.
- **`connect-src`:** it's needed only if the remote's code calls `fetch`, `WebSocket` or `EventSource` on its own origin.

```http
Content-Security-Policy: default-src 'self'; worker-src 'self' https://editor.example.com; script-src 'self' https://editor.example.com; connect-src 'self' https://editor.example.com; style-src 'self'
```

Send it as a response header. A worker isn't governed by the page's `<meta>` policy: it gets the policy sent with its own script, so the bootstrap's response needs these directives too ([hosting](hosting.md#content-security-policy)). Under `@isoloop/vite`, `isolateOrigins` sets all three on the dev and preview servers; your production server sends its own header.

A server that can't send headers, such as GitHub Pages, runs the workers without a policy.

Under a strict `script-src`, with Zod schemas in your contracts, call `z.config({ jitless: true })` so Firefox doesn't report Zod's one-off compile check as a violation ([contracts](contracts.md#the-contracts-module)).

The remote's server also answers cross-origin: it sends `Access-Control-Allow-Origin` on its entry and its chunks, as for any cross-origin isolate ([hosting](hosting.md#cors-for-cross-origin-isolates)).

## Load remotes in your own code

`defineMfLoader` makes one loader per worker for the `mf:` scheme. To load remotes from code of your own in a worker, such as a headless isolate that picks a remote at run time, use `createRemoteLoader` from `@isoloop/federation/loader`. It takes the same `shared` list and the remotes, and `load('<remote>/<expose>')` returns the exposed module as `import()` would.

```ts
import { createRemoteLoader } from '@isoloop/federation/loader';
import { version } from 'preact/package.json';

const remotes = createRemoteLoader({
  remotes: { engine: { entry: 'https://engine.example.com/remoteEntry.js' } },
  shared: { preact: { version, import: () => import('preact') } },
});
const mod = await remotes.load('engine/Engine');
```

It keeps one federation instance, prints the same messages, and `add(remotes)` registers more remotes later. A name that's already known keeps its entry, and giving it another throws.

## Limits

- **Isolates only.** `mf:` loads a remote's exposed module as an isolate. On the main thread, use the federation runtime's own `loadRemote`.
- **ES module entries only.** A `var` entry is refused, with a message naming the remote. Rebuild the remote with an ES module entry.
- **One federation instance per worker.** A pool's members share it. An isolate in a worker of its own makes its own. A member of a pool that restarts alone, while the pool's worker keeps running, reuses the worker's instance. When the worker itself restarts, as when the isolate has a worker of its own or a pool crashes, the new worker makes a new instance, and the entry loads again, from the HTTP cache when the remote's headers allow it.
- **Shared modules aren't shared across workers.** The loader's copy is downloaded once per page, but each worker that uses it holds its own. Pools put several isolates in one worker, so they can share it ([pools](pools.md)). A worker can also hold [more than one copy](#how-many-copies-a-worker-holds).
- **The loader entry is yours to keep current.** It lists the shared modules and their versions by hand, and a drift from the remotes' versions shows only as the message above.
- **CSS that a remote's code imports isn't applied** in an isolate. This is tested for remotes built with Vite and with Rsbuild.
  - **Vite, with `isoloop()`:** the chunk loads without its CSS. Under `vite dev`, an isolate whose code imports CSS fails to load from the remote's dev server.
  - **Rsbuild:** the remote's `remoteEntry.js` checks for a `document` once, when it runs in a worker. A worker gets a `document` when its first isolate with a surface starts. If the worker had one by then, a chunk that has CSS of its own crashes the isolate that loads it. The message is `document.getElementsByTagName is not a function`. An isolate with a surface in a worker of its own crashes this way. If the worker had none, the chunk loads without its CSS, as in a headless isolate in a worker of its own. In a pool, the order decides for every member that loads the remote: when a visual member started first, headless members crash too, and when a headless member loaded the remote first, visual members load without the CSS.

  Pass the CSS to `ctx.styles` as a string instead. With either bundler, `import css from './panel.css?inline'` gives it ([hosting](hosting.md#limits)).
- **The CSP needs the remotes' origins** in `worker-src` and `script-src`, and in `connect-src` when the remote's code makes requests of its own. It's sent as a header, not a `<meta>` tag.
- **Experimental.** `KernelConfig.sources` and `@isoloop/federation` may change before 1.0.

## See also

- [Isolates](isolates.md): what a remote's exposed module is.
- [Worker pools](pools.md): sharing one worker, and its loader.
- [Hosting](hosting.md): headers, CSP and CORS for production.
- [Inspection](inspection.md): the source shown for each isolate.
- [What Isoloop can't hide](limits.md): the costs that apply to every app.
