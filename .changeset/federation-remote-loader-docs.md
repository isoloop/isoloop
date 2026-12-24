---
'@isoloop/federation': patch
---

The TSDoc of `createRemoteLoader` and the README say where it's for: loading remotes from code of your own in a worker. The README's "isolates only" limit now names the `mf:` scheme, which loads a remote's exposed module as an isolate. Nothing changes in how the package works.
