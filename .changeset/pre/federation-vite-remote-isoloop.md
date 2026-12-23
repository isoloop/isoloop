---
'@isoloop/federation': patch
---

Add `isoloop()` from `@isoloop/vite` to the plugins of a remote built with Vite. Without it, a lazy `import()` in the remote's code whose chunk has imports or CSS of its own crashes the isolate. The Module Federation guide's remote config shows it, with what `isoloop()` sends on the remote's dev and preview servers.
