---
'@isoloop/federation': patch
---

The Module Federation guide's Vite remote config now adds `isoloop()` from `@isoloop/vite`. Without it, a lazy `import()` in a remote's code whose chunk has imports or CSS of its own runs Vite's preload helper, which looks for the page's `document`, and the isolate crashes. Add `isoloop()` to a Vite remote's plugins. The chunk then loads, though CSS it imports isn't applied in an isolate: the guide's limits say to pass it to `ctx.styles`. On the remote's dev and preview servers it also sends Isoloop's Content-Security-Policy; `isoloop({ csp: false })` sends none.
