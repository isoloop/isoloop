---
'@isoloop/bus': minor
'@isoloop/protocol': minor
'@isoloop/host': patch
---

Waking a suspended isolate that watches a topic no longer reads the topic's whole retained log again (`@experimental` watchers, ADR 0023 point 45). The bus keeps a topic's snapshot map past the 5 s grace while a suspended isolate, visual or headless, had a watch on it, and each snapshot now first catches the map up from where it was last read to. A woken watcher's snapshot costs the topic's keys plus the records published since, whatever the length of the log. A bus restart still starts with no map. The host's `detach` message gains `suspended`, sent when an isolate suspends.
