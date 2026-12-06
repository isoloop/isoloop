---
'@isoloop/bus': minor
'@isoloop/protocol': minor
'@isoloop/runtime': minor
---

Publishes made together reach the bus as one message; each still settles on its own. The publishes an isolate makes in one microtask, such as a loop of `ctx.bus.publish` calls, go out as one message, and the bus answers the ones it settles together in one reply. A lone publish goes out as before. Each record is still checked, appended and answered on its own and in order, so a record that fails its schema rejects only its own `publish`. While contracts load, each record counts against the 1,000-call buffer as if it were sent alone.
