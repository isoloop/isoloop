---
'@isoloop/host': patch
---

A `kernel.subscribe` handler that unsubscribes, destroys the kernel or crashes the bus now stops the records after it in the same delivery from reaching the handler. Before, the rest of a delivery that came in as one batch still reached it.
