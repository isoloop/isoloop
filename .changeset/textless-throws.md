---
'@isoloop/bus': patch
'@isoloop/runtime': patch
---

A schema can no longer leave a publish pending, or crash the bus, by what it throws or by a result that can't be read. That includes a value with no text, such as `Object.create(null)`, and a revoked `Proxy`.

- The publish or request rejects with `invalid` when the schema throws or rejects, or when its result can't be read.
- On a persistent topic, it rejects with `not_encodable` when the schema's output throws as the bus checks that it can be stored, whatever it throws. Before, it never settled.
- A seed's `map` that throws such a value, or returns one, has that record rejected.
- An isolate whose module, `start()` or bus handler throws such a value, or that passes one to `ctx.reportError`, is reported like any other error, with "a value with no text" as its message.
