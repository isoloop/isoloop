---
'@isoloop/runtime': patch
---

Docs only (`@experimental` watchers). `ctx.bus.watch`'s TSDoc now says that the 100 ms a pool waits for a member covers an `onView` whose promise is pending, and that an `onView` that computes for longer isn't skipped: the pool's members share one thread, so the others wait until it returns.
