---
'@isoloop/host': patch
---

A `kernel.on` listener that throws no longer stops the kernel's work. Its error is logged with `console.error`, the other listeners for the event run, and the kernel carries on. Before, a throw on `isolate:crash` left the isolate in `restarting` for good, and a throw on `bus:restart` left running isolates on the old bus connection, with nothing they published arriving. Two things change for a page that relied on the throw: a call such as `kernel.spawn()` no longer throws the listener's error, and the page's `error` or `unhandledrejection` event no longer fires for it, so report it from inside the listener if your error monitor uses those events. This covers what a listener throws synchronously. When an `async` listener rejects, the page's `unhandledrejection` event still fires, as before.
