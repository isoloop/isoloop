---
'@isoloop/host': patch
---

A `kernel.subscribe` callback that unsubscribes, calls `kernel.destroy()` or crashes the bus now gets none of the records after it in the same delivery. Before, the rest of a delivery that came in as one batch still reached it. Records delivered later, while `kernel.destroy()` waits for the isolates to stop, reach it as before.
