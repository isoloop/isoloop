---
'@isoloop/protocol': patch
'@isoloop/runtime': patch
'@isoloop/host': patch
---

Freezing a watched value (`@experimental` watchers; in a pool, or with the kernel's `dev: true`) now also walks a `Map` or `Set` that is already frozen, or that was made not extensible while empty: what it holds is frozen like the rest of the value. Before, the walk stopped there and left its entries unfrozen. The walk reads a `Map`'s or `Set`'s entries with the built-in iterators, so a subclass that overrides its iterator can't change what gets frozen. A plain object or array that is already frozen still stops the walk. The `OnView` docs now also say that an `Error`'s `cause` is frozen when the value reaches it through a plain object, an array, a `Map` or a `Set` as well.
