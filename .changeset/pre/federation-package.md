---
'@isoloop/federation': minor
---

New package, `@experimental`: Module Federation remotes as isolates. `mfSource({ loader, remotes })` gives `KernelConfig.sources` the `mf` scheme, so a manifest's `src: 'mf:<remote>/<expose>'` loads the remote's exposed module in the isolate's worker.

The app writes a loader entry, `export default defineMfLoader({ shared })` from `@isoloop/federation/loader`, built as its own module (`?isolate` under `@isoloop/vite`). It provides the shared modules, each with the version the app bundles, so the remotes in a worker can use one copy. A shared module it doesn't provide comes from the first remote that has one, and a remote that brings another version of one it provides is named with both versions, with whether it took the loader's copy; each is said once per module in a worker. `mfSource` gives the inspection feed the remote's entry URL as an `mf:` isolate's source. A worker has one federation instance, which a pool's members share.

Remotes need an ES module entry. Any other is refused with a message naming the remote and saying to build it with `library: { type: 'module' }`, and a failed load names the remote, the expose and the entry URL. `createRemoteLoader` is the package's interface over `@module-federation/runtime` 2.9.6, a pinned dependency.
