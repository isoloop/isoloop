---
'@isoloop/runtime': patch
'@isoloop/react': patch
'@isoloop/preact': patch
'@isoloop/host': patch
---

The docs for `bus.request`, `useRequest` and `kernel.request` now say that the first reply the bus receives settles the request, valid or not. They said the first valid reply wins, but a reply that fails the `reply` schema settles it too: the caller gets `reply_invalid`, and later replies get `already_replied`.
