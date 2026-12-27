---
'@isoloop/host': patch
---

An isolate restarted while it waits to wake, behind `suspend.maxConcurrentWakes` others, wakes normally the next time it's suspended. Before, `kernel.resume()`, a new record or a surface coming into view could leave it `suspended`, or it could wake once with nothing asking for it.
