---
'@isoloop/host': patch
---

A `kernel.request` made while the bus restarts, or sent again because the bus died before answering it, now waits until the host's `kernel.respond` responder has subscribed on the new bus. Before, it could reach the new bus ahead of that subscribe: the responder never got it, and the caller timed out. The request's timeout still runs from the call. An isolate's `bus.request` doesn't wait.
