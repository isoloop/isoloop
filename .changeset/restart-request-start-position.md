---
'@isoloop/host': patch
---

`kernel.request`'s documentation now says when an isolate that restarts within the timeout still gets the request: when it subscribes with `from: 'committed'` or `'earliest'`. Behaviour is unchanged.
