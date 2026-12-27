---
'@isoloop/bus': patch
---

A record that arrives while a headless isolate is being suspended now wakes it. Before, a record published between the `suspended` event and the end of the isolate's worker waited until another record came, or until `kernel.resume()`. The bus now checks, when a suspended isolate disconnects, for records from others that it hasn't finished, on the topics it subscribes to or watches. One thing changes for an isolate that leaves such a record uncommitted, because its handler threw or because it commits by hand: it's started once more after it falls asleep and gets that record and those after it again, where it used to sleep until the next record. Members of a pool that watch a topic aren't covered yet; their subscriptions are.
