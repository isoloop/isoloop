---
'@isoloop/protocol': patch
'@isoloop/runtime': patch
'@isoloop/host': patch
---

With the kernel's `dev: true`, a watched value's `Map`s and `Set`s are now walked when the value is frozen (`@experimental` watchers): the plain objects and arrays a `Map` or `Set` holds, keys included, are frozen like the rest of the value, so a change to one of them throws in strict code. Before, a `Map` or `Set` and everything in it were left unfrozen. The `Map` or `Set` itself is still not frozen and changes through `set`, `add`, `delete` and `clear`. Typed arrays, `ArrayBuffer`, `Date`, `RegExp` and other objects stay unfrozen, and so does an `Error`, whose `cause` is frozen only if the value also reaches it through a plain object, an array, a `Map` or a `Set`. A value with no `Map` or `Set` in it is frozen as before, and without `dev` only the values watched in a pool are frozen.
