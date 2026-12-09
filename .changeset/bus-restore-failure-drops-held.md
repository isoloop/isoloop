---
'@isoloop/bus': patch
---

When a stored record breaks the restore of persistent topics, the bus now stops taking messages and closes the isolate connections it held while loading its contracts, as it does when the contracts fail. Before, it kept holding those connections and queueing what was sent to it until the host replaced the worker. The error it reports still has no `code`, so the host restarts the bus as before.
