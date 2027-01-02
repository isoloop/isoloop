---
'@isoloop/runtime': patch
---

An isolate that has 1,000 unanswered calls when the bus restarts keeps its subscriptions and watches. Before, the limit on waiting calls also refused to start them again on the new bus: each was reported as a non-fatal `bus_unavailable` error and got no record until the isolate restarted. New calls past the limit still reject.
