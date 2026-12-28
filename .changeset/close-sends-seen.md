---
'@isoloop/runtime': patch
---

An isolate with a worker of its own that stops, restarts or is suspended now tells the bus about the last watched values it handled, along with its last commits. Before, that was dropped when it closed within `bus.commitIntervalMs` (100 ms) of handling them, so the bus counted them as unfinished. A pool member's watches go through its pool and aren't sent this way. When the bus worker is down, an isolate that handled a watched value in that last interval now waits for the bus before it stops, up to the 1 s stop grace, as one with commits to send already did.

An isolate's last commits now also go out when it has as many calls waiting as it may have (1,000). Before, they were lost, and the records came again at the next start.
