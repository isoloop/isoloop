---
'@isoloop/runtime': patch
---

A pool whose members only watch topics no longer falls asleep before the bus has taken their watches. Before, when the bus took longer to start than `suspend`'s `afterMs`, the pool slept first, and no record on those topics woke it. A watch that the bus hasn't answered now counts as a call in flight for its pool member, as it does for an isolate in a worker of its own.
