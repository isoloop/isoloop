# @isoloop/federation

## 0.3.0-next.5

### Patch Changes

- Updated dependencies [dd0863a]
- Updated dependencies [a5f55fd]
- Updated dependencies [5a7d249]
- Updated dependencies [6850c30]
  - @isoloop/host@0.3.0-next.5

## 0.3.0-next.4

### Patch Changes

- 8ad7ec5: Keep CSS imports out of the code a remote built with Rsbuild exposes as an isolate. A chunk with CSS of its own crashes an isolate whose worker had a `document` when the remote's `remoteEntry.js` ran, such as an isolate with a surface in a worker of its own, with `document.getElementsByTagName is not a function`. A headless isolate in a worker of its own loads without the CSS. Import the CSS as a string with `?inline` and pass it to `ctx.styles`. The Module Federation guide says so.
- Updated dependencies [6262d3e]
- Updated dependencies [6262d3e]
- Updated dependencies [bca2205]
  - @isoloop/host@0.3.0-next.4

## 0.3.0-next.3

### Patch Changes

- 6780878: Add `isoloop()` from `@isoloop/vite` to the plugins of a remote built with Vite. Without it, a lazy `import()` in the remote's code whose chunk has imports or CSS of its own crashes the isolate. The Module Federation guide's remote config shows it, with what `isoloop()` sends on the remote's dev and preview servers.
- @isoloop/host@0.3.0-next.3

## 0.3.0-next.2

### Minor Changes

- 0258a50: New package, `@experimental`: Module Federation remotes as isolates. `mfSource({ loader, remotes })` gives `KernelConfig.sources` the `mf` scheme, so a manifest's `src: 'mf:<remote>/<expose>'` loads the remote's exposed module in the isolate's worker.
  
  The app writes a loader entry, `export default defineMfLoader({ shared })` from `@isoloop/federation/loader`, built as its own module (`?isolate` under `@isoloop/vite`). It provides the shared modules as singletons, each with the version the app bundles, so a worker loads them once. A shared module it doesn't provide comes from the first remote that has one, and a remote that brings another version of one it provides is named with both versions and the copy it uses; each is said once per module in a worker. `mfSource` gives the inspection feed the remote's entry URL as an `mf:` isolate's source. A worker has one federation instance, which a pool's members share.
  
  Remotes need an ES module entry. Any other is refused with a message naming the remote and saying to build it with `library: { type: 'module' }`, and a failed load names the remote, the expose and the entry URL. `createRemoteLoader` is the package's interface over `@module-federation/runtime` 2.9.6, a pinned dependency.

### Patch Changes

- af1363e: A scheme name in `KernelConfig.sources` starts with a lowercase letter, then lowercase letters, digits and `-`: `1x` and `-x` make `createKernel` throw `invalid_config`, and `x1-` is fine.
  
  When a remote brings a version of a shared module that the loader also provides, the loader's message now says which copy the remote uses. For a remote that shares the module as a singleton it says why: the loader's copy when it is newer than the remote's, whatever range the remote's build asks for, and the remote's own copy when the loader's is older. For a remote that doesn't, it says which copy the remote took, with no claim about its range. The docs state which version each bundler records for a subpath (Vite the root's, Rsbuild the subpath's own `package.json` version when it has one, a `version` in the remote's share config overriding it) and what a remote that isn't a singleton takes, per bundler.
- Updated dependencies [7d5d302]
- Updated dependencies [91d2b9a]
- Updated dependencies [af1363e]
- Updated dependencies [0258a50]
- Updated dependencies [cfda389]
- Updated dependencies [bcb34ba]
- Updated dependencies [7c74e8e]
- Updated dependencies [6c985e0]
  - @isoloop/host@0.3.0-next.2
