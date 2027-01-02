---
'@isoloop/host': patch
---

Stopping isolates from a `kernel.on` listener no longer leaves workers running that nothing can end. `kernel.restart(id)` from the isolate's own `stopped` event does nothing now, because the stop wins. Before, it started a worker that `kernel.isolates()` didn't list and `kernel.destroy()` didn't end. An isolate that is stopped and spawned again while it waits to wake, from a listener that hears another one start, gets one worker, where it got two. And `kernel.destroy()` ends every isolate and the bus when a listener stops one of the isolates, or calls `destroy()` itself, while it runs. Before, it rejected with `No isolate "…"` and left the rest running. An isolate that the page spawns while `destroy()` runs is ended too, without a `stopped` event or its `onShutdown` handlers. Before, it could be left running.
