---
'@isoloop/runtime': minor
'@isoloop/protocol': minor
'@isoloop/host': minor
---

In a pool, members' watches (`ctx.bus.watch` and `useWatch`, `@experimental`) now go through the pool worker's own bus connection instead of each member's port: the bus sends each view once per pool worker, and every member gets only the keys it watches. Values handed to a pool member's `onView` are always deep-frozen, since members share one realm: changing one throws in strict mode. Only plain objects and arrays are frozen, including the plain objects and arrays a `Map` or `Set` holds, keys included; the `Map` or `Set` itself still changes through `set`, `add`, `delete` and `clear`. Typed arrays, `DataView`, `ArrayBuffer`, `Date`, `RegExp` and other objects inside a value are not frozen, nor is an `Error`, whose `cause` is frozen only if the value also reaches it through a plain object, an array, a `Map` or a `Set`. A member whose `onView` hasn't settled within 100 ms is skipped, and gets one view with every key that changed once it settles, so a slow or hidden member doesn't hold the others back. A member's busy time includes its share of applying the views it reads, a view counts as a delivery for suspension only for the members it called, and an error from a member's watch (a refused grant, an `onView` that throws) goes to that member alone. Own workers watch as before.
