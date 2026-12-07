---
'@isoloop/federation': patch
---

The TSDoc of `SharedModule.version` says to give a subpath the version the remote's bundler records: the Vite plugin records the package root's, and Rsbuild the subpath's own `package.json` version when it has one.
