---
'@isoloop/runtime': patch
'@isoloop/react': patch
'@isoloop/preact': patch
---

Docs only (`@experimental` watchers). `useWatch`'s TSDoc now says that the next view waits for the next frame of the isolate's worker after the render commits, and that the values are deep-frozen in a pool, and everywhere with the kernel's `dev: true`. `ctx.bus.watch`'s TSDoc now says that a pool member whose `onView` hasn't settled 100 ms after a view is skipped and later gets one view with every key that changed, and that a woken isolate's watches start again from a snapshot.
