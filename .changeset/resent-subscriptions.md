---
'@isoloop/protocol': patch
'@isoloop/bus': patch
'@isoloop/runtime': patch
'@isoloop/host': patch
---

Two fixes to where a subscription starts after the bus worker restarts.

- **On a memory topic,** a subscription from `latest`, the default, that was running now gets what was published while the bus restarted. That goes for isolates, `kernel.subscribe`, a consumer group whose running member reaches the new bus first, and `useTopic`, which stayed empty until the next record. Before, those records never arrived, and no error said so.
- **On a persistent topic,** a new subscription starts at its `from`. Before, it started after the last offset committed under the isolate's id, also when an earlier instance had committed it, before a page reload for example. `earliest` skipped records, and on a compacted topic could give none; `latest` got records from before it subscribed. The same happened to a `kernel.subscribe` that the crashed bus hadn't answered.
- **What you may notice:** on a memory topic a record can now arrive twice after a crash with `latest` too, when the old bus delivered it and didn't get to answer its publisher. After a bus worker hangs, records up to about 10 s old can arrive late.

The bus port's `subscribe` message has a new optional field, `resent`. A message without it works as before.
