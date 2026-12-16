---
'@isoloop/bus': patch
---

On a persistent topic, a request the bus delivered before a bus restart can be answered after it by a responder that reattached and hadn't committed the request, whether it or the requester reattaches first. Before, a responder that got the request again before the requester re-sent it had its reply refused, with `timeout` or `forbidden`, and the requester waited out its timeout. Now the new bus counts the responder as a recipient and keeps a reply that comes before the re-send, up to the default request timeout, then sends it to the requester when the re-send arrives.
