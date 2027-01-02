---
'@isoloop/host': patch
---

A value that can't be copied to a worker, such as a function, no longer leaves workers running or stops a bus restart halfway.

- `config`: each failed start ends its worker. The isolate still crashes with `spawn_failed` and fails past the restart limit. Before, every try left a worker that not even `kernel.destroy()` ended.
- `grants`: `kernel.spawn` throws the `DataCloneError` whether the bus runs or not, and the isolate isn't listed, so its id is free. Before, it stayed listed as `restarting`, and with the bus down the error came later, uncaught.
- `grants` that can no longer be copied when the bus restarts, or a `bus`, `grants` or `pool` getter in the manifest that throws then: that isolate crashes, and the other isolates and the host's subscriptions are connected to the new bus. Such a getter that restarts its own isolate doesn't stop them either. Before, those after it weren't connected.
- `bus.delivery`: the kernel keeps the values it checked in `createKernel`. Before, a change to that object later could keep the bus from coming back after a crash.
