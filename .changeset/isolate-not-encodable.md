---
'@isoloop/runtime': patch
---

`ctx.bus.publish`, `request` and `reply` with a value that can't be copied to the bus worker, such as one holding a function, or whose getter throws, whatever it throws, now reject with a `BusError` whose code is `not_encodable`, and only that call fails. Before, such a `publish` crashed the isolate and lost the other publishes made in the same microtask, and `request` and `reply` rejected with the browser's own `DataCloneError` and counted as unanswered calls from then on. After a bus restart, an unanswered call whose value can no longer be copied is rejected the same way, and the calls after it are still sent again.
