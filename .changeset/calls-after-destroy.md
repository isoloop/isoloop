---
'@isoloop/host': patch
---

Once `kernel.destroy()` has ended the bus, every `kernel.publish`, `kernel.request` and `kernel.dropTopic` still waiting for an answer rejects with `bus_unavailable`. So does a `publish` or `dropTopic` made later. Before, a publish around `destroy()` could stay pending for ever. A page that doesn't handle the rejection of such a call now gets an `unhandledrejection` event for it.
