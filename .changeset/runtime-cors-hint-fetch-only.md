---
'@isoloop/runtime': patch
---

A cross-origin isolate module that loads and then throws while it evaluates no longer crashes with the CORS hint "(a cross-origin isolate needs CORS headers; see docs/guide/hosting.md)" after its error. The hint now follows only a failure to fetch the module, which the browser reports as a `TypeError` worded as a loader error, so the crash message shows the module's own error on its own. When a browser words a failed fetch in a way the runtime doesn't recognise, the crash message gives the browser's error without the hint.
