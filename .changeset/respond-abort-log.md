---
'@isoloop/host': patch
---

A `kernel.respond` handler that throws or rejects after its `signal` aborted is no longer logged with `console.error`. The signal aborts when the reply can no longer be delivered: when `kernel.destroy()` ends the bus, or when the bus worker that delivered the request dies. Before, a handler that passes `signal` to its work logged an error each time either happened. A handler that fails while its `signal` is live is logged as before, also when it fails with an `AbortError` of its own.
