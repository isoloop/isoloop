---
'@isoloop/host': patch
'@isoloop/federation': patch
---

A scheme name in `KernelConfig.sources` starts with a lowercase letter, then lowercase letters, digits and `-`: `1x` and `-x` make `createKernel` throw `invalid_config`, and `x1-` is fine.

When a remote shares another version of a module that the loader also provides, the loader's message names the remote and both versions. The docs state which version each bundler records for a subpath (Vite the root's, Rsbuild the subpath's own `package.json` version when it has one, a `version` in the remote's share config overriding it) and what a remote that isn't a singleton takes, per bundler.
