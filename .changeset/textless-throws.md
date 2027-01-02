---
'@isoloop/bus': patch
'@isoloop/runtime': patch
---

These cases of a topic's schema going wrong in the bus are now answered with an error. Before, the call could stay pending, hold up the publishes after it on the topic, or crash the bus.

- **The schema throws or rejects with a value that has no text,** such as `Object.create(null)` or a revoked `Proxy`: the publish rejects with `invalid`.
- **Reading the `value` or `issues` of the schema's result throws:** the publish rejects with `invalid`, also when it waits behind another one, or for a seed.
- **The schema's output on a persistent topic throws as it's encoded:** the publish rejects with `not_encodable`. Before, only the codec's own errors did this.
- **A reply's checked value can't be copied, with `dev` off:** the reply rejects with `not_encodable`, and the request with `reply_invalid`, as with `dev` on. If the caller hasn't sent its request again yet after a bus restart, only the request rejects.

A value with no text is also reported, as "a value with no text", in these places:

- a seed's `map` throws it: that record is rejected;
- the contracts throw it as they load, or as their export is read: the bus fails with `contracts_failed` or `contracts_invalid`;
- a promise in the bus worker rejects with it and nobody handles that: the bus keeps running;
- an isolate's module, `start()`, scheme loader or bus handler throws it, or `ctx.reportError` is called with it.

One case stays as it was: with `dev` off, a publish on a memory topic whose output can't be copied succeeds, and delivering the record crashes the bus. Turn on `dev` to have such a publish rejected.
