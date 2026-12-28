---
'@isoloop/runtime': patch
---

An isolate that stops, restarts or is suspended now tells the bus about the last watched values it handled, along with its last commits. Before, that was dropped when it closed within `bus.commitIntervalMs` (100 ms) of handling them, so the bus counted them as unfinished. Its last commits also go out when it has as many calls waiting as it may have (1,000); before, they were lost, and the records came again at the next start.
