---
'@isoloop/host': minor
'@isoloop/protocol': patch
---

`kernel.respond(topic, handler)` answers a requestable topic from the host (`@experimental`), for work that has to run on the main thread. Each request on the topic, from `kernel.request` or an isolate's `bus.request`, runs the handler with the request's value and `{ id, from, via, key, signal }`, and what it returns or resolves with is the reply, checked against the topic's `reply` schema. It returns `off()`. The responder has a bus connection of its own, subscribed from `latest`: call it right after `createKernel`, before spawning the isolates that request the topic. It throws a `BusError` at once for a topic it can't answer: `forbidden`, `bus_unavailable`, `unknown_topic` and `not_requestable` as `kernel.request` does, and `invalid` when the topic already has a host responder or is exposed to agents. Handlers run at once, and the responder commits every request before the oldest one still running. A handler that throws or rejects is logged with `console.error` and sends no reply. `off()` takes no new requests, and lets running handlers reply. After a bus restart the responder is bound to the new bus before anything else, its handlers' `signal` aborts and their replies are dropped; `signal` also aborts on `kernel.destroy()`.

`kernel.request` no longer fails with `no_responder` while its topic has a host responder, and the error's message names both kinds of responder. The `no_responder` doc comment in `@isoloop/protocol` says so.
