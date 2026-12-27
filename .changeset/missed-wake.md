---
'@isoloop/bus': patch
---

A record that arrives while a headless isolate is being suspended now wakes it. Before, a record published between the `suspended` event and the end of the isolate's worker waited until another record came, or until `kernel.resume()`. The bus now checks, when a suspended isolate disconnects, for records that it hasn't finished, from outside it and its pool, on the topics it subscribes to or watches. One thing changes for an isolate that leaves such a record uncommitted, because its handler threw or because it commits by hand: it's started once more after it falls asleep and gets that record and those after it again, where it used to sleep until the next record. Watches of pool members aren't covered; their subscriptions are. Isolates in workers of their own that subscribe to or watch each other's `onShutdown` records now wake each other when they fall asleep at the same time too, as they already did when one fell asleep after the other.
