---
'@isoloop/bus': patch
---

A subscriber from `latest` that waits for a topic's seed now gets the records that waited with it. Before, it started after them: a record published while a persistent topic seeded never reached it, and a request sent then timed out. It can get a record sent before it subscribed, when both waited for the same seed. If more records waited than the topic retains, an isolate's subscription gets `onGap` for the ones retention dropped. Subscribers from `earliest` or `committed` start where they did.
