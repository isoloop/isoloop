---
'@isoloop/host': patch
---

Three fixes to the page's own use of the bus while it restarts or fails.

- A `kernel.request` made in the `abort` listener of a `kernel.respond` handler, as the bus dies, always goes to the next bus. Before, it could be lost when another responder on its topic was still subscribing, and ended in `timeout`.
- A `kernel.subscribe` made and ended while no bus runs never reaches the next bus. Before, in Chromium and WebKit, the bus delivered up to 1,000 records to it that nobody read, and `bus:metrics` listed it until the next bus restart.
- A `kernel.watch` still waiting when the contracts fail to load, or are invalid, logs a `bus_unavailable` error to the console, as it does when the bus has crashed past its restart limit.
