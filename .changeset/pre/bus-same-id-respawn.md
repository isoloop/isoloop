---
'@isoloop/bus': patch
---

An isolate stopped and spawned again at once under the same id, before the bus has loaded its contracts, keeps its bus connection. The bus replayed the second `attach`'s port under the first one, closed it with the `detach` in between, and left the new instance on a closed port: its publishes and the records it watched never arrived, with no error. Each `attach` that waits for the contracts now takes its own port when it is replayed, and the replay keeps the order the messages arrived in.
