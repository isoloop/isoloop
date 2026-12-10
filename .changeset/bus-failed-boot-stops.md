---
'@isoloop/bus': patch
---

When the bus fails to start, it now stops sending heartbeats, so the failed worker no longer looks alive to the host. When reading persistent topics back throws a `DOMException` and starting the bus in memory then fails as well, the bus now reports a fatal error without a `code`, so the host restarts it. Before, that failure became an unhandled rejection: the bus never sent `ready`, and the host waited for its ready timeout before restarting it.
