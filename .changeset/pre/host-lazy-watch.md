---
'@isoloop/host': minor
---

`kernel.watch` loads its code on the first call, so a page that never calls it doesn't load the watch code. The code is a chunk of its own, 4.2 KB minified and 1.9 KB gzipped, that the browser fetches when the first watch is made. `kernel.watch` still returns its `unwatch` function at once: watches made while the chunk loads wait and start when it arrives, and the function drops one that hasn't started. If the chunk fails to load, for example a stale file after a deploy, the error is logged, the waiting watches stay queued, and the next `kernel.watch` loads it again and starts them. A host page without `kernel.watch` is 1.9 KB smaller minified (0.6 KB gzipped) than before, and 3.7 KB smaller (1.2 KB gzipped) in an app that already has a dynamic `import()`, measured with Vite 8.3.8.
