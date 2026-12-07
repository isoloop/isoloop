---
'@isoloop/bus': minor
'@isoloop/protocol': minor
---

The bus can serve a pool's watchers through one connection per pool (`@experimental` watchers). The host's `attach` message gains `pool` and `token` for a pool member, and `hub` for the pool's own watch connection. On that connection, `join` and `leave` messages say which member watches which topic, naming the member and its instance token, and the bus checks each member's subscribe grant at its `join`: a refused member gets `forbidden` while the others carry on. A `join` that arrives before its member's `attach` waits for it, and one from an instance already detached is refused with `not_found`. The bus ends the connection's watch of a topic when its last member leaves. A member that suspends sleeps on the keys it had joined, under its own id. The watcher figures in `bus:metrics` gain `members`, the number of member watches on a topic, while each pool connection counts as one watch.
