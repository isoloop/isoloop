---
'@isoloop/host': patch
---

Calling the kernel from an isolate's own event now works as it does outside a listener. The kernel finishes its own work on the isolate for a step before it tells the listeners, and each listener gets one isolate's events in the order its states changed, whichever listener caused them. Three things were wrong before. `kernel.restart(id)` from `isolate:state`, on `failed`, left the fallback over the running isolate. `kernel.stop(id)` from `isolate:crash` ended with a `restarting` event for an isolate that was gone. And `kernel.restart(id)` from `isolate:crash`, or from `isolate:state` on `restarting`, waited out the backoff, where it now starts the isolate at once. So a listener that restarts an isolate on every `isolate:crash` no longer has the backoff as a pause, and since each call clears the restart counts, it has no limit either. The fallback is also shown before the `crashed` and `failed` events, no longer after them.
