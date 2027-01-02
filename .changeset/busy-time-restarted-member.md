---
'@isoloop/runtime': patch
---

In a pool, a restarted isolate's `busyMs` no longer includes time the copy before it spent:

- When the new copy began while the old one was still stopping, its next report also counted the old one's unreported time and its `onShutdown` handlers.
- An isolate stopped while its module was still loading had its `start` called once the module had loaded. Now it isn't. The work of that `start` could be billed to the restarted copy, and with React the whole pool could stop rendering.
