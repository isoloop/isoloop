---
'@isoloop/host': patch
'@isoloop/federation': patch
---

A scheme name in `KernelConfig.sources` starts with a lowercase letter, then lowercase letters, digits and `-`: `1x` and `-x` make `createKernel` throw `invalid_config`, and `x1-` is fine.

When a remote brings a version of a shared module that the loader also provides, the loader's message now says which copy the remote uses. For a remote that shares the module as a singleton it says why: the loader's copy when it is newer than the remote's, whatever range the remote's build asks for, and the remote's own copy when the loader's is older. For a remote that doesn't, it says which copy the remote took, with no claim about its range. The docs state which version each bundler records for a subpath (Vite the root's, Rsbuild the subpath's own `package.json` version when it has one, a `version` in the remote's share config overriding it) and what a remote that isn't a singleton takes, per bundler.
