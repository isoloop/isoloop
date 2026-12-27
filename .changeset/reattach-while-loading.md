---
'@isoloop/runtime': patch
---

An isolate that is still loading when the bus worker restarts now connects to the new bus once it has loaded. Before, the runtime dropped the new connection: the isolate showed as `running`, but nothing it published arrived, its subscriptions got no records, and no error said so. When the bus restarts more than once during loading, the isolate uses the newest connection. The same goes for the members of a pool. The bus treats that connection as a reconnected one: the isolate's first subscription to each memory topic gets `onReset`, and one to a persistent topic starts after the offset committed under the isolate's id, if there is one, whatever its `from`.
