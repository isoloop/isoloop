---
'@isoloop/host': patch
'@isoloop/runtime': patch
---

The `bus_unavailable` error for too many calls waiting now says what to do: "Too many bus calls waiting for an answer (limit 1,000): await publishes or keep fewer in flight". It names the actual limit. Only the message changed, not the code.
