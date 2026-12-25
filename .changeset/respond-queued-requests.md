---
'@isoloop/host': patch
---

A `kernel.request` on a topic the host answers with `kernel.respond`, made while the bus starts or restarts, or sent again because the bus died before answering it, now waits until the responder has subscribed on the new bus. Before, it could reach the new bus ahead of that subscribe: the responder could then miss it, and the caller timed out. The request's timeout still runs from the call. Publishes and isolates' requests don't wait, so a `kernel.publish` made after a waiting request can reach the bus first.
