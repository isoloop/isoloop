---
'isoloop': patch
---

`isoloop migrate 0.2` now rewrites a local interface or type whose `publish` member has the 0.1 shape, `publish(topic, r: { key?, value })`, to `publish(topic, value, opts?: { key? })` when its topic is a `TopicRef` or the file rewrote an Isoloop call, and marks it to check by hand otherwise. It no longer marks `publish` calls whose topic is a string or template literal, or calls on a receiver it can't name whose record has fields besides `value` and `key`: neither can be Isoloop's.
