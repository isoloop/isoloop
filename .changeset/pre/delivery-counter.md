---
'@isoloop/bus': minor
'@isoloop/protocol': minor
'@isoloop/host': minor
'@isoloop/devtools': minor
---

The bus counts its deliveries. Each row of `BusMetrics.subscriptions` (and so the inspection feed's `metrics` message) has `deliveriesPerSec` and `recordsPerDelivery`, averaged over the last sample (a consumer group has one row for all its members), and `BusMetrics.ports` counts `deliver`, `publish`, `publishes`, `result` and `results` messages a second on each isolate's port. All of these are `@experimental`. `InspectBus.delivery` carries `{ windowMs, max }` when `KernelConfig.bus.delivery` was set, and is absent otherwise. When it is present, the devtools Bus tab shows "Delivery: window N ms, cap M (set in KernelConfig)" and two columns on the Subscriptions rows, deliveries a second and records per delivery; without it the tab looks as before.
