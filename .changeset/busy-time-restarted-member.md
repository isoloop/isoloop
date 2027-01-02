---
'@isoloop/runtime': patch
---

In a pool, a restarted isolate's `busyMs` no longer includes time the copy before it spent. When the new copy began while the old one was still stopping, the new one's next report also counted the old one's unreported time and its `onShutdown` handlers.
