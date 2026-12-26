---
'@isoloop/runtime': patch
'@isoloop/react': patch
'@isoloop/preact': patch
---

Docs only (`@experimental` watchers). `useWatch`'s TSDoc now says that the next view waits for the next frame of the isolate's worker after the render commits, and that the values are deep-frozen in a pool, and everywhere with the kernel's `dev: true`. `ctx.bus.watch`'s TSDoc now says that a pool member whose `onView` is still waiting after 100 ms is skipped and later gets one view with every key that changed, that an `onView` that computes isn't skipped and holds up the pool's other members, and that a woken isolate's watches start again from a snapshot.
