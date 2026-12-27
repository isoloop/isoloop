---
'@isoloop/protocol': patch
'@isoloop/runtime': patch
---

`ctx.bus.publish`, `request` and `reply` also reject with `not_encodable` when a getter of the value throws something that can't be turned into text, such as `Object.create(null)`. The error's message then gives no reason.
