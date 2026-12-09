---
'@isoloop/vite': patch
---

A lazy `import()` in an isolate built inside a Vite app loads when the chunk it imports has imports or CSS of its own. Vite's preload helper, which a build puts in front of such an import, reached for the page's `document`: it threw `NotSupportedError` in a visual isolate and `ReferenceError` in a headless one. In a worker the helper now imports the chunk directly; on the page it preloads as before. In a build, CSS that an isolate's code imports isn't loaded in the worker: pass it to `ctx.styles`, as the hosting guide shows.
