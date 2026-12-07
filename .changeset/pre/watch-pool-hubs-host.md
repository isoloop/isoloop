---
'@isoloop/host': minor
'@isoloop/protocol': minor
'@isoloop/runtime': minor
'@isoloop/bus': patch
---

Each pool worker now gets a bus connection of its own for its members' watches (`@experimental` watchers). The host opens it when the pool's worker starts, sends its port to the worker in a new `hub` message before the first member's `init`, and detaches it when the worker ends; after a bus restart the worker gets a new port in a `hub` message with `reattach`. Own workers get none. Each start of a pool member is a new instance with a token of its own: the host sends it in the member's `attach` with the pool's name and in its `init` (new `token` field), and keeps it when the member is reattached after a bus restart. In `bus:metrics`, the row of `ports` for a pool's connection carries `hub` with the pool's name.
