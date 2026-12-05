---
'@isoloop/bus': minor
'@isoloop/host': minor
'@isoloop/protocol': minor
---

The bus groups records into fewer deliveries while a stream is busy (ADR 0028). A subscription that got nothing in the last millisecond gets a new record at once, as before. Once it has been sent something, records that arrive within the window wait for the window's end, or until 64 are ready, and reach its handler together in one delivery. A lone record, such as one published by a click, isn't delayed. On a stream that stays busy, browsers stretch the window to about 4 ms, because they raise a timer set from inside another timer to at least 4 ms after a few rounds.

Records still reach each handler one at a time, in order, with the same offsets; what changes is that several can arrive in the same task. Code that expects one handler call per `publish`, or reads a record straight after its `publish` settles, may see it a few milliseconds later than before.

`KernelConfig.bus.delivery` (`@experimental`) sets the window and the cap: `{ windowMs, max }`, defaults 1 ms and 64. `windowMs: 0` delivers every record as soon as it's appended, as before. `@isoloop/protocol` exports `DeliveryConfig`, `deliveryProblem` and the defaults.
