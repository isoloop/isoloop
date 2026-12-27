---
'@isoloop/host': patch
---

`kernel.destroy()` keeps the bus running until every isolate has stopped, including one that was already stopping. Before, after a `kernel.stop(id)` you didn't await, or with a second `kernel.destroy()`, the bus could end while the isolate's `onShutdown` handlers were still running, and the `signal` of a running `kernel.respond` handler aborted early. In those cases `destroy()` can now take longer, up to the 1 s stop grace. A record published shortly before the last isolate stops can still be lost.
