---
'@isoloop/protocol': minor
'@isoloop/runtime': minor
'@isoloop/host': minor
---

With the kernel's `dev: true`, the values a watch hands over are deep-frozen before `onView` runs, in an isolate's own worker (`ctx.bus.watch`, `useWatch`) and on the host (`kernel.watch`), so a change to one throws in strict code. Without `dev` they stay unfrozen, as before. Typed arrays and `DataView` are skipped, and `ArrayBuffer`, `Map`, `Set` and `Date` are not frozen, so they can still change: treat watched values as read-only. `@isoloop/protocol` exports the helper as `deepFreeze` (`@internal`) and `WatchesOptions` takes it as a `freeze` hook.
