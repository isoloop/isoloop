---
'@isoloop/host': minor
---

`kernel.watch` loads its code on the first call, so a page that never calls it doesn't load the watch code. The code is a chunk of its own that the browser fetches when the first watch is made. `kernel.watch` still returns its `unwatch` function at once: watches made while the chunk loads wait and start when it arrives, and the function drops one that hasn't started. If the chunk fails to load, for example a stale file after a deploy, the error is logged, the waiting watches stay queued, and the next `kernel.watch` loads it again and starts them. The sizes are in the bundle size guide (`docs/guide/bundle-size.md`).
