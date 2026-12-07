---
'@isoloop/host': patch
'@isoloop/federation': patch
---

A scheme name in `KernelConfig.sources` starts with a lowercase letter, then lowercase letters, digits and `-`: `1x` and `-x` make `createKernel` throw `invalid_config`, and `x1-` is fine.

When a remote brings a version of a shared module that the loader also provides, the loader's message now says which copy the remote uses and why: the loader's copy when it is newer than the remote's, whatever range the remote's build asks for, and the remote's own copy, so the worker holds two, when the loader's is older.
