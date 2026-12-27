---
'@isoloop/host': patch
---

`kernel.publish` and `kernel.request` count the calls waiting for the bus the same way while it restarts: publishes and requests together, up to 1,000. Before, `kernel.publish` counted only the waiting publishes. With requests waiting too, a publish can now reject with `bus_unavailable` sooner than it did.
