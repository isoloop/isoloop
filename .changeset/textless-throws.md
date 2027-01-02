---
'@isoloop/bus': patch
'@isoloop/runtime': patch
---

A schema that throws a value with no text, such as `Object.create(null)`, no longer leaves the publish pending or crashes the bus: the publish rejects with `invalid`. On a persistent topic, a publish whose schema output throws as it's read, whatever it throws, now rejects with `not_encodable`, where it never settled. An isolate whose module or `start()` throws a value with no text, or that passes one to `ctx.reportError`, is reported like any other error, with "a value with no text" as its message.
