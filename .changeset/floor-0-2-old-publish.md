---
'@isoloop/host': minor
'@isoloop/runtime': minor
'@isoloop/protocol': minor
---

breaking: an isolate built before 0.2 no longer starts. `defineIsolate` stamps an isolate with the version it was built with, and the host now refuses a stamp below 0.2: the isolate goes to `failed` with `isolate_too_old`, with no restart, a message that names both versions, and its `start` never runs. 0.1's `ctx.bus.publish(topic, { value, key? })`, which 0.2 kept for those isolates with a deprecation warning, is removed with its warning. To bring such an isolate up to date, run `npx isoloop@latest migrate 0.2 --from 0.1 --write` in its own project, install a newer `@isoloop` version there, no newer than the host's, and rebuild it: see [From 0.1 to 0.2](https://isoloop.dev/docs/getting-started/#from-01-to-02). The command marks the calls it can't rewrite safely; the guide also lists the calls it can't see, and which of those neither TypeScript nor the topic's schema reports. An isolate without a stamp isn't checked, and has had the current `publish` since 0.2.
