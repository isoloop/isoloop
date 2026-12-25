---
'@isoloop/protocol': patch
---

The comment on the internal `DEFAULT_DELIVERY_MAX` says what it sets: how many ready records end the wait, not how many one `deliver` carries. Nothing changes in how the bus delivers.
