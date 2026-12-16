---
'@isoloop/protocol': minor
'@isoloop/bus': minor
'@isoloop/devtools': minor
---

The bus metrics' watched-topic rows (`TopicWatchMetrics`) gain an optional `snapshotKeys`: how many keys the snapshot map the bus keeps for the topic holds, present while it keeps one (`@experimental`). The devtools watcher table shows each topic's pool member watches beside its watches, and its kept snapshot map with the key count, in words ("kept, 4 keys" or "none kept"). The "showed 1 of every N records" ratio still comes from the `records` and `values` totals, in which a pool's worker counts as one watch.
