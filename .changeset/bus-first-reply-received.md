---
'@isoloop/bus': patch
---

The first reply the bus receives for a request now settles it, even when the topic's `reply` schema checks asynchronously. A later reply rejects with `already_replied` at once, and the first reply's check decides the answer: its value if it passes, `reply_invalid` to the requester if it fails. Before, with an async `reply` schema, the reply whose check finished first settled the request. A reply refused with `too_large` or `forbidden` still settles nothing. An async check that never finishes now holds the request: the requester gets `timeout`, and a later reply can't answer it.
