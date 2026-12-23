# @isoloop/vite

## 0.3.0-next.5

No changes in this release.

## 0.3.0-next.4

No changes in this release.

## 0.3.0-next.3

### Patch Changes

- be3b422: A lazy `import()` in an isolate built inside a Vite app loads when the chunk it imports has imports or CSS of its own. Vite's preload helper, which a build puts in front of such an import, reached for the page's `document`: it threw `NotSupportedError` in a visual isolate and `ReferenceError` in a headless one. In a worker the helper now imports the chunk directly; on the page it preloads as before. CSS that an isolate's code imports isn't loaded in the worker: pass it to `ctx.styles` as a string, as the hosting guide shows.

## 0.3.0-next.2

### Patch Changes

- 1a88495: `isolateOrigins` also goes in the default policy's `worker-src`, next to `script-src` and `connect-src`. Firefox checks the static imports of a cross-origin isolate module against `worker-src`, so an isolate with chunks on another origin failed to start under the old policy. The hosting guide's `worker-src` row and example policy say the same.

## 0.3.0-next.1

No changes in this release.

## 0.3.0-next.0

No changes in this release.

## 0.2.0

### Minor Changes

- 75ada9c: `crossOriginIsolated` in `isoloop()` and `headersFor()` now also takes `'credentialless'`: the dev and preview servers send COOP `same-origin` with COEP `credentialless` instead of `require-corp`. Cross-origin `no-cors` requests then load without cookies, so third-party images and scripts without a `Cross-Origin-Resource-Policy` header aren't blocked. Chromium 96 and Firefox 119 on desktop isolate the page under it; Safari and Firefox for Android ignore the value, so there the page isn't cross-origin isolated. `true` sends `require-corp`, as before. `'credentialless'` is experimental and may change before 1.0.

### Patch Changes

- abf56ab: The host writes the `style` an isolate renders through the element's CSSOM (`el.style.cssText`) instead of `setAttribute('style', …)`, and the devtools panel styles its own page elements the same way. A page with surfaces now works under `style-src 'self'`, with no `'unsafe-inline'`: before, the browser dropped those styles and logged a violation for each. `devCsp()` still allows `'unsafe-inline'` in `style-src`, for the `<style>` elements Vite's dev server injects; its TSDoc and the hosting guide say so.

## 0.2.0-next.2

No changes in this release.

## 0.2.0-next.1

No changes in this release.

## 0.2.0-next.0

### Minor Changes

- 75ada9c: `crossOriginIsolated` in `isoloop()` and `headersFor()` now also takes `'credentialless'`: the dev and preview servers send COOP `same-origin` with COEP `credentialless` instead of `require-corp`. Cross-origin `no-cors` requests then load without cookies, so third-party images and scripts without a `Cross-Origin-Resource-Policy` header aren't blocked. Chromium 96 and Firefox 119 on desktop isolate the page under it; Safari and Firefox for Android ignore the value, so there the page isn't cross-origin isolated. `true` sends `require-corp`, as before. `'credentialless'` is experimental and may change before 1.0.

### Patch Changes

- abf56ab: The host writes the `style` an isolate renders through the element's CSSOM (`el.style.cssText`) instead of `setAttribute('style', …)`, and the devtools panel styles its own page elements the same way. A page with surfaces now works under `style-src 'self'`, with no `'unsafe-inline'`: before, the browser dropped those styles and logged a violation for each. `devCsp()` still allows `'unsafe-inline'` in `style-src`, for the `<style>` elements Vite's dev server injects; its TSDoc and the hosting guide say so.

## 0.1.0

The first release of the Vite plugin.

- **The workers:** `virtual:isoloop/workers` gives `createKernel` the URLs of the isolate bootstrap and the bus worker.
- **Isolates by import:** `import url from './cart?isolate'` gives a URL to spawn, and a build emits that module on its own.
- **Isolates built apart:** build named isolates, or a repository of nothing else, for another team's host, with a manifest of the files.
- **Headers in development:** dev and preview send the Content-Security-Policy Isoloop needs, and cross-origin isolation when you ask.
- **A guard for production:** a build fails if the development-only MCP connection is still in it.

The changes made during the previews are in the `0.1.0-next.N` sections below.

## 0.1.0-next.12

### Patch Changes

- 3afc5f8: Each package's homepage on npm is its page on isoloop.dev, and each has search keywords. The public packages' npm descriptions say that they're Isoloop's and what each one does.
- 03d13ef: Each package has a README on npm: what it gives you, how to install it, a small example, and links to its guides and API reference.

## 0.1.0-next.11

No changes in this release.

## 0.1.0-next.10

### Patch Changes

- 23c1bb4: Every public export of `@isoloop/vite`, `@isoloop/balancer`, `@isoloop/devtools` and `@isoloop/webmcp` has its reference comment: a lead sentence, its parameters, what it returns and throws, and each option's default. `isoloop()`, `createBalancer`, `connectDevtools` and `connectWebMCP` each have an example.

## 0.1.0-next.9

### Minor Changes

- e5f3377: The API freeze marks Isoloop's own internals `@internal`, so they leave the public API and its reference: the bus's engine, storage and broker types and its helpers (`Broker`, `TsEngine`, `MemoryStorage`, `LogEngine`, `estimateSize`, `isContracts`, `topicConfig` and the rest), host's `HostRenderBridge`, runtime's `REQUIRES`, vite's `ISOLATES_ID`, `MANIFEST` and `WORKERS_ID`, and the worker DOM and applier in `@isoloop/dom/worker` and `@isoloop/dom/host`. They're still exported for the other `@isoloop/*` packages; app code shouldn't import them. `@isoloop/protocol` and `@isoloop/codec` say they're internal packages in their READMEs.
- 5793b1a: Names settled for the API freeze:
  
  - `@isoloop/vite`: `IsolateManifest`, the type of `isoloop-manifest.json`, is now `BuildManifest`, so it no longer shares a name with host's spawn manifest.
  - `@isoloop/host`: `kernel.request`'s options type is now `KernelRequestOptions` (`key`, `timeoutMs`, `signal`, `via`).
  - `@isoloop/runtime`: exports `RequestOptions` (`key`, `timeoutMs`), the type of `bus.request`'s options. `@isoloop/react` and `@isoloop/preact` re-export it for `useRequest`, in place of their own copies.
  - `@isoloop/balancer`: `createBalancer` takes host's `Kernel`. `KernelLike`, `ManifestLike`, `BeatLike`, `CrashLike`, `FailedLike` and `PoolLike` are no longer exported, and every export is `@experimental`.
  - Marked `@experimental`: consumer groups (`SubscribeOptions.group`, `autoCommit`, `bus.commit`) and request/reply (`bus.request`, `bus.reply`, a topic's `reply` schema, `useRequest`, `RequestOptions`).

## 0.1.0-next.8

No changes in this release.

## 0.1.0-next.7

No changes in this release.

## 0.1.0-next.6

No changes in this release.

## 0.1.0-next.5

### Patch Changes

- 9582e91: In dev, `@isoloop/vite` keeps `@isoloop/devtools` out of dependency pre-bundling (`optimizeDeps.exclude`), so the panel's default URL (`new URL('./panel.js', import.meta.url)`) reaches the published `panel.js`. With `@isoloop/vite`, `connectDevtools` needs no `src`; with another bundler, pass the URL it serves `@isoloop/devtools/panel` at.

## 0.1.0-next.4

No changes in this release.

## 0.1.0-next.3

### Minor Changes

- c2ad524: New, `@experimental`: `connectDevMCP(kernel, { token, url?, title? })` from the new entry `@isoloop/host/dev-mcp`, the page side of the dev MCP ([ADR 0018](https://github.com/isoloop/isoloop/blob/main/docs/adr/0018-tools-for-agents.md), decision 8). It dials `isoloop mcp`'s WebSocket (`ws://127.0.0.1:4317` by default) and sends the kernel's exposed tools (`kernel.tools()`). It answers each call with `kernel.request(tool.topic, input, { timeoutMs: tool.timeoutMs, via: 'mcp' })`, aborts the request when the agent cancels, and sends a failure's `BusError` code and message. It keeps retrying while the CLI isn't running, backing off to one try every 30 s, and stops on a wrong token or a bad hello. The returned function disconnects it. Import it behind `if (import.meta.env.DEV)`.
  
  `@isoloop/vite` fails a production build whose output still contains `@isoloop/host/dev-mcp`, unless you pass `isoloop({ allowDevMcp: true })`. An import that is tree-shaken away, or dropped behind `import.meta.env.DEV`, passes.
- 12e43d0: `kernel.inspect()` now shows each isolate's memory, in Chromium on a cross-origin isolated page (ADR 0020, decision 4). The host measures with `performance.measureUserAgentSpecificMemory()` while a reader listens, at most every 5 s, and gives each isolate its worker's bytes as `memory: { bytes, at }`; a pool's members share their worker's figure (`shared: true`). The snapshot carries it and a new `memory` feed message sends it, to `ctx.inspector` too. Chromium answers at its next garbage collection, so a figure is coarse and can be many seconds old. Without cross-origin isolation, and in Firefox and Safari, there is no figure. `@isoloop/vite`'s existing `crossOriginIsolated: true` makes the dev and preview servers send the headers this needs. To tell workers apart, each one starts from `@isoloop/runtime/worker` with a fragment of its own. `virtual:isoloop/workers` now marks that entry's URL with `#isoloop-entry` for this, and the worker's `ready` reports that it started from it. Workers started from `@isoloop/runtime/bootstrap` directly keep one shared URL and get no memory figure. `@experimental`.

## 0.1.0-next.2

No changes in this release.

## 0.1.0-next.1

No changes in this release.

## 0.1.0-next.0

### Minor Changes

- 0e0ca1c: The `isoloop()` Vite plugin: the bootstrap and bus worker URLs (`virtual:isoloop/workers`), the dev server's CSP and headers, and isolate builds with a manifest, including isolates built apart from the host ([ADR 0012](https://github.com/isoloop/isoloop/blob/main/docs/adr/0012-isolates-built-apart.md)).
  
  This entry replaces the interim notes written during development with the package as it stands before its first versioned prerelease.
  
  The working notes written before this release are kept as history in [`docs/history/interim-changesets.md`](https://github.com/isoloop/isoloop/blob/main/docs/history/interim-changesets.md).
