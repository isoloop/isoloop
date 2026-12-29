---
'@isoloop/host': patch
---

A record that any member of a suspended pool watches now wakes the pool. Before, the bus forgot the watches of the member that finished shutting down last, so no record on the topics or keys that only this member watched woke the pool, and there was no error. A pool with one member that only watches was never woken by a record. For a visual member, which records don't wake, the bus now keeps the snapshot maps of its watched topics while it sleeps, as it does for the pool's other members.

The last member's watches now also wake the pool for a record that a member publishes in `onShutdown` without waiting for the publish, when that record lands after the last member has gone, for example because the topic's schema validates asynchronously. A pool that does this at every shutdown can keep starting again, as it already could with subscriptions.

Every isolate is now disconnected from the bus before its worker ends, not after. A publish that an `onShutdown` handler doesn't wait for could already be lost when the isolate stops, and in Firefox this was measured more often with the new order, also for isolates in their own worker. Await a publish whose record you need.
