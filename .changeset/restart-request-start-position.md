---
'@isoloop/host': patch
---

`kernel.request`'s documentation now gives the condition on its restart promise: an isolate that restarts within the timeout gets the request when it subscribes with `from: 'committed'` or `'earliest'`. Behaviour is unchanged.
