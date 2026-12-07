---
'@isoloop/runtime': minor
---

In a pool, members' watches (`ctx.bus.watch` and `useWatch`, `@experimental`) now go through the pool worker's own bus connection instead of each member's port: the bus sends each view once per pool worker, and every member gets only the keys it watches. Values handed to a pool member's `onView` are always deep-frozen, since members share one realm: changing one throws in strict mode. Typed arrays, `ArrayBuffer`, `Map`, `Set` and `Date` stay mutable. A member whose `onView` hasn't settled within 100 ms is skipped, and gets one view with every key that changed once it settles, so a slow or hidden member doesn't hold the others back. A member's busy time includes its share of applying the views it reads, a view counts as a delivery for suspension only for the members it called, and an error from a member's watch (a refused grant, an `onView` that throws) goes to that member alone. Own workers watch as before.
