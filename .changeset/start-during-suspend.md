---
'@isoloop/host': patch
---

An isolate started again while it's still shutting down for suspension keeps its new worker. Before, the kernel ended the new worker 1 s after the suspension instead of the old one: the isolate turned `blocked`, crashed as `unresponsive`, and only ran again about 10 s later. `kernel.resume()`, `kernel.restart()`, a surface coming back into view, a bus restart, and a record for another member of the same pool could all cause it. The isolate now waits until its old worker has finished, 1 s at most, before it goes to `loading`. However often it's woken or restarted during that wait, it starts once: if the browser then fails to create the worker, the next try comes after the backoff. The same now holds for an isolate that is stopped, spawned again and then restarted several times before its old worker has finished; that could use up its restart limit and end in `failed`.
