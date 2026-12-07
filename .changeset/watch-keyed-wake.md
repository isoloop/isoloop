---
'@isoloop/bus': minor
---

A suspended isolate whose watch has `keys` now wakes only for records with one of those keys (`@experimental` watchers). Before, any record on a topic it watched woke it. A record without a key counts as the key `null`. An isolate that also subscribes to the topic, or watches it without `keys`, still wakes on any record. On a topic with such sleepers, each append does one key lookup however many isolates sleep there; other topics do no extra work.
