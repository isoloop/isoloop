---
'@isoloop/protocol': patch
'@isoloop/host': patch
---

`kernel.publish` and `kernel.request` reject with a `BusError` whose code is `not_encodable` when the value can't be copied to the bus worker, such as one holding a function or a DOM node, or whose getter throws, whatever it throws. Before, they rejected with the browser's own error, and the next bus restart stopped halfway: running isolates weren't connected to the new bus, `bus:restart` didn't fire, and calls queued behind the bad one were never sent. Now only the bad call rejects, whether it's sent at once, queued during a restart, sent again after one, or waiting for a `kernel.respond` handler to subscribe.
