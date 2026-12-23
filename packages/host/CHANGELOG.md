# @isoloop/host

## 0.3.0-next.5

### Minor Changes

- 6850c30: In a pool, members' watches (`ctx.bus.watch` and `useWatch`, `@experimental`) now go through the pool worker's own bus connection instead of each member's port: the bus sends each view once per pool worker, and every member gets only the keys it watches. Values handed to a pool member's `onView` are always deep-frozen, since members share one realm: changing one throws in strict mode. Only plain objects and arrays are frozen, including the plain objects and arrays a `Map` or `Set` holds, keys included; the `Map` or `Set` itself still changes through `set`, `add`, `delete` and `clear`. Typed arrays, `DataView`, `ArrayBuffer`, `Date`, `RegExp` and other objects inside a value are not frozen, nor is an `Error`, whose `cause` is frozen only if the value also reaches it through a plain object, an array, a `Map` or a `Set`. A member whose `onView` hasn't settled within 100 ms is skipped, and gets one view with every key that changed once it settles, so a slow or hidden member doesn't hold the others back. A member's busy time includes its share of applying the views it reads, a view counts as a delivery for suspension only for the members it called, and an error from a member's watch (a refused grant, an `onView` that throws) goes to that member alone. Own workers watch as before.

### Patch Changes

- dd0863a: A burst of records on a watched topic now keeps its pace from start to end (`@experimental` watchers). A view that arrives right after the previous view's `seen` goes out now counts as part of a burst and sends its own `seen` at once. Before, a burst whose second view came one commit interval or more after its first was held to about one view per interval (10 a second with the default 100 ms) until it ended. On a port that only watches, with no subscription beside it, this happened to every burst that followed a quiet spell. Now `ctx.bus.watch` and `kernel.watch` get one view per settled `onView` through the whole burst, and `useWatch` about one per frame of its own thread. Watchers therefore do more work in a burst: more `onView` calls, more messages on the port and, for a visual isolate, more renders. A quiet topic, whose next view comes well after the last `seen` went out, still sends its `seen` with the next commits. A watcher on a loaded thread or behind a slow bus worker can drop back to about one view per interval. WebKit also stayed at about that rate when measured. The figures are in the limits guide (`docs/guide/limits.md`).
- a5f55fd: Freezing a watched value (`@experimental` watchers; in a pool, or with the kernel's `dev: true`) now also walks a `Map` or `Set` that is already frozen, or that was made not extensible while empty: what it holds is frozen like the rest of the value. Before, the walk stopped there and left its entries unfrozen. The walk reads a `Map`'s or `Set`'s entries with the built-in iterators, so a subclass that overrides its iterator can't change what gets frozen. A plain object or array that is already frozen still stops the walk. The `OnView` docs now also say that an `Error`'s `cause` is frozen when the value reaches it through a plain object, an array, a `Map` or a `Set` as well.
- 5a7d249: With the kernel's `dev: true`, a watched value's `Map`s and `Set`s are now walked when the value is frozen (`@experimental` watchers): the plain objects and arrays a `Map` or `Set` holds, keys included, are frozen like the rest of the value, so a change to one of them throws in strict code. Before, a `Map` or `Set` and everything in it were left unfrozen. The `Map` or `Set` itself is still not frozen and changes through `set`, `add`, `delete` and `clear`. Typed arrays, `ArrayBuffer`, `Date`, `RegExp` and other objects stay unfrozen, and so does an `Error`, whose `cause` is frozen only if the value also reaches it through a plain object, an array, a `Map` or a `Set`. A value with no `Map` or `Set` in it is frozen as before, and without `dev` only the values watched in a pool are frozen.
- Updated dependencies [dd0863a]
- Updated dependencies [a5f55fd]
- Updated dependencies [5a7d249]
- Updated dependencies [6850c30]
  - @isoloop/protocol@0.3.0-next.5
  - @isoloop/dom@0.3.0-next.5

## 0.3.0-next.4

### Minor Changes

- 6262d3e: `kernel.respond(topic, handler)` answers a requestable topic from the host (`@experimental`), for work that has to run on the main thread. Each request on the topic, from `kernel.request` or an isolate's `bus.request`, runs the handler with the request's value and `{ id, from, via, key, signal }`, and what it returns or resolves with is the reply, checked against the topic's `reply` schema. It returns `off()`. The responder has a bus connection of its own, subscribed from `latest`: call it right after `createKernel`, before spawning the isolates that request the topic. A `kernel.request` made right after `respond` waits until the responder has subscribed. It throws a `BusError` at once for a topic it can't answer: `forbidden`, `bus_unavailable`, `unknown_topic` and `not_requestable` as `kernel.request` does, and `invalid` when the topic already has a host responder or is exposed to agents. Handlers run at once, and the responder commits every request before the oldest one still running. A handler that throws or rejects, or whose reply can't be copied to the bus worker, is logged with `console.error` and sends no reply. `off()` takes no new requests, and lets running handlers reply. A handler that calls `off()` or `kernel.destroy()` before its first `await`, or crashes the bus, starts none of the requests delivered with it after its own. Requests that arrive while `kernel.destroy()` waits for the isolates to stop still reach the handler. A reply it sends before the isolates have stopped usually reaches the caller, but one sent shortly before they stop can be lost, and that caller times out. Once it has resolved, the topic no longer counts as answered for `no_responder`. After a bus restart the responder is bound to the new bus before anything else, its handlers' `signal` aborts and their replies are dropped; `signal` also aborts when `kernel.destroy()` ends the bus.
  
  `kernel.request` no longer fails with `no_responder` while its topic has a host responder, and the error's message names both kinds of responder. The `no_responder` doc comment in `@isoloop/protocol` says so.

### Patch Changes

- 6262d3e: A `kernel.subscribe` callback that unsubscribes, calls `kernel.destroy()` or crashes the bus now gets none of the records after it in the same delivery. Before, the rest of a delivery that came in as one batch still reached it. Records delivered later, while `kernel.destroy()` waits for the isolates to stop, reach it as before.
- bca2205: The docs for `bus.request`, `useRequest` and `kernel.request` now say that the first reply the bus receives settles the request, valid or not. They said the first valid reply wins, but a reply that fails the `reply` schema settles it too: the caller gets `reply_invalid`, and later replies get `already_replied`.
- Updated dependencies [6262d3e]
  - @isoloop/protocol@0.3.0-next.4
  - @isoloop/dom@0.3.0-next.4

## 0.3.0-next.3

### Patch Changes

- @isoloop/dom@0.3.0-next.3
  - @isoloop/protocol@0.3.0-next.3

## 0.3.0-next.2

### Minor Changes

- 7d5d302: `kernel.watch` loads its code on the first call, so a page that never calls it doesn't load the watch code. The code is a chunk of its own, 4.2 KB minified and 1.9 KB gzipped, that the browser fetches when the first watch is made. `kernel.watch` still returns its `unwatch` function at once: watches made while the chunk loads wait and start when it arrives, and the function drops one that hasn't started. If the chunk fails to load, for example a stale file after a deploy, the error is logged, the waiting watches stay queued, and the next `kernel.watch` loads it again and starts them. A host page without `kernel.watch` is 1.9 KB smaller minified (0.6 KB gzipped) than before, and 3.7 KB smaller (1.2 KB gzipped) in an app that already has a dynamic `import()`, measured with Vite 8.3.8.
- 91d2b9a: The inspection feed shows where a scheme isolate's code came from. An isolate whose `src` names a source scheme registered in `KernelConfig.sources` has `source: { scheme, detail }` (`@experimental`) in `kernel.inspect().snapshot()` and over the `inspect` grant, where `detail` is what follows `<scheme>:` in its `src`. An isolate loaded by URL has no `source`. The devtools panel shows it under the isolate's id in the Isolates tab. `kernel.isolates()` is unchanged.
- 0258a50: A source scheme can say what the inspection feed shows as its isolates' source: `SourceScheme.detail(rest)` (`@experimental`) runs on the page and returns the feed's `source.detail`, such as a remote's entry URL. Without it, or when it throws, `detail` is the part of `src` after `<scheme>:`. `KernelConfig.sources` refuses a `detail` that isn't a function with `invalid_config`.
- cfda389: An isolate can be loaded through a source scheme instead of a URL. `KernelConfig.sources` (`@experimental`) registers schemes by name, each with a loader module's URL and plain data: `sources: { mf: { loader, data } }`. A manifest `src` of the form `<scheme>:<rest>`, such as `mf:editor/Editor.isolate`, is then loaded in the isolate's worker by that loader module: the worker imports it once and calls its default export's `load(rest, data)`, which returns the isolate module. Members of a pool share the worker's loader module.
  
  A scheme name starts with a lowercase letter, then lowercase letters, digits and `-`. `http`, `https`, `blob`, `data`, `file` and `isoloop` are reserved, and `createKernel` throws `invalid_config` for them, for a missing loader URL, and for `data` that doesn't survive `structuredClone`. A loader that throws or rejects fails the isolate as a failed import does, with the same restarts.
  
  A `src` such as `mff:editor/Editor.isolate`, a scheme followed by no `//` that isn't registered and isn't one of those URL schemes, makes `spawn` throw `invalid_manifest`, naming the scheme. Before, such a `src` was resolved as a URL and its import failed in the worker. A `src` with `//` after its scheme, such as `chrome-extension://…`, loads as a URL, as before.
  
  Isolate code doesn't change. `@isoloop/host` exports the `SourceScheme` type, and `@isoloop/protocol` the `InitSource` type of the `init` message's new `source` field.
- bcb34ba: Each pool worker now gets a bus connection of its own for its members' watches (`@experimental` watchers). The host opens it when the pool's worker starts, sends its port to the worker in a new `hub` message before the first member's `init`, and detaches it when the worker ends; after a bus restart the worker gets a new port in a `hub` message with `reattach`. Own workers get none. Each start of a pool member is a new instance with a token of its own: the host sends it in the member's `attach` with the pool's name and in its `init` (new `token` field), and keeps it when the member is reattached after a bus restart. In `bus:metrics`, the row of `ports` for a pool's connection carries `hub` with the pool's name.
- 6c985e0: With the kernel's `dev: true`, the values a watch hands over are deep-frozen before `onView` runs, in an isolate's own worker (`ctx.bus.watch`, `useWatch`) and on the host (`kernel.watch`), so a change to one throws in strict code. Without `dev` they stay unfrozen, as before. Typed arrays and `DataView` are skipped, and `ArrayBuffer`, `Map`, `Set` and `Date` are not frozen, so they can still change: treat watched values as read-only. `@isoloop/protocol` exports the helper as `deepFreeze` (`@internal`) and `WatchesOptions` takes it as a `freeze` hook.

### Patch Changes

- af1363e: A scheme name in `KernelConfig.sources` starts with a lowercase letter, then lowercase letters, digits and `-`: `1x` and `-x` make `createKernel` throw `invalid_config`, and `x1-` is fine.
  
  When a remote brings a version of a shared module that the loader also provides, the loader's message now says which copy the remote uses. For a remote that shares the module as a singleton it says why: the loader's copy when it is newer than the remote's, whatever range the remote's build asks for, and the remote's own copy when the loader's is older. For a remote that doesn't, it says which copy the remote took, with no claim about its range. The docs state which version each bundler records for a subpath (Vite the root's, Rsbuild the subpath's own `package.json` version when it has one, a `version` in the remote's share config overriding it) and what a remote that isn't a singleton takes, per bundler.
- 7c74e8e: Waking a suspended isolate that watches a topic no longer reads the topic's whole retained log again (`@experimental` watchers). The bus keeps a topic's snapshot map past the 5 s grace while a suspended isolate, visual or headless, had a watch on it, and each snapshot now first brings the map up to date, from where it was last read to the tail. A woken watcher's snapshot costs the topic's keys plus the records published since, whatever the length of the log. A bus restart still starts with no map. The host's `detach` message gains `suspended`, sent when an isolate suspends.
- Updated dependencies [b9f6908]
- Updated dependencies [91d2b9a]
- Updated dependencies [0258a50]
- Updated dependencies [cfda389]
- Updated dependencies [022c1e3]
- Updated dependencies [bcb34ba]
- Updated dependencies [7c74e8e]
- Updated dependencies [6c985e0]
  - @isoloop/protocol@0.3.0-next.2
  - @isoloop/dom@0.3.0-next.2

## 0.3.0-next.1

### Minor Changes

- 1dd1d0a: The bus groups records into fewer deliveries while a stream is busy. A subscription that got nothing in the last millisecond gets a new record at once, as before. Once it has been sent something, records that arrive within the window wait for the window's end, or until 64 are ready, and reach its handler together in one delivery. A lone record, such as one published by a click, isn't delayed. On a stream that stays busy, browsers stretch the window to about 4 ms, because they raise a timer set from inside another timer to at least 4 ms after a few rounds.
  
  Records still reach each handler one at a time, in order, with the same offsets; what changes is that several can arrive in the same task. Code that expects one handler call per `publish`, or reads a record straight after its `publish` settles, may see it a few milliseconds later than before.
  
  `KernelConfig.bus.delivery` (`@experimental`) sets the window and the cap: `{ windowMs, max }`, defaults 1 ms and 64. `windowMs: 0` delivers every record as soon as it's appended, as before. `@isoloop/host` and `@isoloop/protocol` export its `DeliveryConfig` type.
- 7b5d631: The bus counts its deliveries. Each row of `BusMetrics.subscriptions` (and so the inspection feed's `metrics` message) has `deliveriesPerSec` and `recordsPerDelivery`, averaged over the last sample (a consumer group has one row for all its members), and `BusMetrics.ports` counts `deliver`, `publish`, `publishes`, `result` and `results` messages a second on each isolate's port. All of these are `@experimental`. `InspectBus.delivery` carries `{ windowMs, max }` when `KernelConfig.bus.delivery` was set, and is absent otherwise. When it is present, the devtools Bus tab shows "Delivery: window N ms, cap M (set in KernelConfig)" and two columns on the Subscriptions rows, deliveries a second and records per delivery; without it the tab looks as before.

### Patch Changes

- Updated dependencies [1dd1d0a]
- Updated dependencies [7b5d631]
- Updated dependencies [55ee397]
  - @isoloop/protocol@0.3.0-next.1
  - @isoloop/dom@0.3.0-next.1

## 0.3.0-next.0

### Patch Changes

- Updated dependencies
  - @isoloop/protocol@0.3.0-next.0
  - @isoloop/dom@0.3.0-next.0

## 0.2.0

### Minor Changes

- d452be7: breaking: `ctx.bus.publish` and `kernel.publish` take the value first and the key in an options object, like `request`, `reply` and `usePublish`: `publish(topic, value, { key? })` instead of `publish(topic, { value, key? })`. `npx isoloop@latest migrate` rewrites the calls it can prove are Isoloop's and marks the ones it can't with a `// isoloop-migrate:` comment; see [From 0.1 to 0.2](https://isoloop.dev/docs/getting-started/#from-01-to-02). An isolate built apart and stamped below 0.2 by `defineIsolate` still gets the old `ctx.bus.publish(topic, { value, key? })` in 0.2, deprecated, with a warning on its first call when the kernel has `dev: true`. `kernel.publish` changes at once. The record on the bus is unchanged.
- 208e22c: breaking: `supervisor.healthyAfterMs` is the healthy run, from `ready` to the last heartbeat, that clears the count of short runs. `supervisor.withinMs` is now only the sliding window that counts restarts; before, it was both. `npx isoloop@latest migrate` sets `healthyAfterMs` to your `withinMs`; see [From 0.1 to 0.2](https://isoloop.dev/docs/getting-started/#from-01-to-02).
  
  The default is 60 000 ms, so an app that sets neither behaves as before. An app that set only `withinMs` would now get a 60 000 ms healthy run instead: run `npx isoloop@latest migrate 0.2 --from 0.1 --write`, which sets `healthyAfterMs` to the same expression beside `withinMs` in a `createKernel` config and flags with `// isoloop-migrate:` the configs it can't rewrite ([the codemod](https://github.com/isoloop/isoloop/blob/main/packages/cli/src/migrate/0.2/healthy-after-ms.ts), [the options](https://github.com/isoloop/isoloop/blob/main/docs/guide/supervision.md#configuring-it)).
  
  Any value other than a positive integer makes `createKernel` throw `invalid_config`. The bus worker follows it too, and `isolate:failed`'s message quotes it when the short-run limit is met.
- 659eefa: `kernel.watch(topic, onView, { keys? })` reads a topic's current value per key from the host, instead of its stream. It is experimental.
  
  - It takes the same arguments as `ctx.bus.watch`: `onView(view, changed)` gets a snapshot first, then the keys that changed, and the next view waits until `onView` returns or its promise settles.
  - The host's watches on one topic share one watch on the bus, on the union of their keys.
  - After a bus restart a persistent topic keeps its values. A memory topic the restart lost comes back empty, with every key it had in `changed`.
  - It throws without `KernelConfig.contracts`, as `kernel.subscribe` does.
  - `@isoloop/host` exports the `OnView` and `WatchOptions` types.
  - The watch logic moved from `@isoloop/runtime` to `@isoloop/protocol`, so the host and the isolate share it; `ctx.bus.watch` behaves as before.

### Patch Changes

- f6c5820: The `bus_unavailable` error for too many calls waiting now says what to do: "Too many bus calls waiting for an answer (limit 1,000): await publishes or keep fewer in flight". It names the actual limit. Only the message changed, not the code.
- 62713d1: The heartbeat kill (`heartbeat.killAfterMs`) and the ready timeout (`heartbeat.readyTimeoutMs`) no longer count time in which the page's main thread was waiting for a CPU. The supervisor adds up how late its own 50 ms check fired and leaves that time out of a worker's silence. A CPU-starved page, where beats are sent but the main thread can't hear them, no longer kills workers that are only slow. A silence of 3 × `killAfterMs` in wall-clock time still terminates the worker, and a start of 3 × `readyTimeoutMs` still times out, so a hung worker on a starved page is killed at most 3 times later. On a page that isn't starved nothing changes. The bus worker's kill and ready timeout work the same way. `blockedAfterMs` and the busy overlay, the restart window (`withinMs`), the healthy run (`healthyAfterMs`) and the backoff stay on wall-clock time.
- eaaa863: A crash loop slower than the restart window now fails. A crash counts toward `supervisor.maxRestarts` when the isolate's healthy run before it (from `ready` to its last heartbeat) was shorter than `supervisor.healthyAfterMs`; a run of `healthyAfterMs` or longer clears the count. The sliding window still applies, and the isolate fails on whichever limit it meets first. Before, an isolate whose crashes took longer to detect than the window allowed restarted without end and never showed its fallback. The bus worker uses the same rule. The backoff grows with the larger of the two counts, Retry clears both, and `isolate:failed`'s message ends with the limit that was met.
- Updated dependencies [d452be7]
- Updated dependencies [abf56ab]
- Updated dependencies [659eefa]
- Updated dependencies [de19016]
- Updated dependencies [f96ad9b]
- Updated dependencies [05e956c]
  - @isoloop/protocol@0.2.0
  - @isoloop/dom@0.2.0

## 0.2.0-next.2

### Patch Changes

- f6c5820: The `bus_unavailable` error for too many calls waiting now says what to do: "Too many bus calls waiting for an answer (limit 1,000): await publishes or keep fewer in flight". It names the actual limit. Only the message changed, not the code.
- @isoloop/dom@0.2.0-next.2
  - @isoloop/protocol@0.2.0-next.2

## 0.2.0-next.1

### Patch Changes

- @isoloop/dom@0.2.0-next.1
  - @isoloop/protocol@0.2.0-next.1

## 0.2.0-next.0

### Minor Changes

- d452be7: breaking: `ctx.bus.publish` and `kernel.publish` take the value first and the key in an options object, like `request`, `reply` and `usePublish`: `publish(topic, value, { key? })` instead of `publish(topic, { value, key? })`. `npx isoloop@latest migrate` rewrites the calls it can prove are Isoloop's and marks the ones it can't with a `// isoloop-migrate:` comment; see [From 0.1 to 0.2](https://isoloop.dev/docs/getting-started/#from-01-to-02). An isolate built apart and stamped below 0.2 by `defineIsolate` still gets the old `ctx.bus.publish(topic, { value, key? })` in 0.2, deprecated, with a warning on its first call when the kernel has `dev: true`. `kernel.publish` changes at once. The record on the bus is unchanged.
- 208e22c: breaking: `supervisor.healthyAfterMs` is the healthy run, from `ready` to the last heartbeat, that clears the count of short runs. `supervisor.withinMs` is now only the sliding window that counts restarts; before, it was both. `npx isoloop@latest migrate` sets `healthyAfterMs` to your `withinMs`; see [From 0.1 to 0.2](https://isoloop.dev/docs/getting-started/#from-01-to-02).
  
  The default is 60 000 ms, so an app that sets neither behaves as before. An app that set only `withinMs` would now get a 60 000 ms healthy run instead: run `npx isoloop@latest migrate 0.2 --from 0.1 --write`, which sets `healthyAfterMs` to the same expression beside `withinMs` in a `createKernel` config and flags with `// isoloop-migrate:` the configs it can't rewrite ([the codemod](https://github.com/isoloop/isoloop/blob/main/packages/cli/src/migrate/0.2/healthy-after-ms.ts), [the options](https://github.com/isoloop/isoloop/blob/main/docs/guide/supervision.md#configuring-it)).
  
  Any value other than a positive integer makes `createKernel` throw `invalid_config`. The bus worker follows it too, and `isolate:failed`'s message quotes it when the short-run limit is met.
- 659eefa: `kernel.watch(topic, onView, { keys? })` reads a topic's current value per key from the host, instead of its stream. It is experimental.
  
  - It takes the same arguments as `ctx.bus.watch`: `onView(view, changed)` gets a snapshot first, then the keys that changed, and the next view waits until `onView` returns or its promise settles.
  - The host's watches on one topic share one watch on the bus, on the union of their keys.
  - After a bus restart a persistent topic keeps its values. A memory topic the restart lost comes back empty, with every key it had in `changed`.
  - It throws without `KernelConfig.contracts`, as `kernel.subscribe` does.
  - `@isoloop/host` exports the `OnView` and `WatchOptions` types.
  - The watch logic moved from `@isoloop/runtime` to `@isoloop/protocol`, so the host and the isolate share it; `ctx.bus.watch` behaves as before.

### Patch Changes

- 62713d1: The heartbeat kill (`heartbeat.killAfterMs`) and the ready timeout (`heartbeat.readyTimeoutMs`) no longer count time in which the page's main thread was waiting for a CPU. The supervisor adds up how late its own 50 ms check fired and leaves that time out of a worker's silence. A CPU-starved page, where beats are sent but the main thread can't hear them, no longer kills workers that are only slow. A silence of 3 × `killAfterMs` in wall-clock time still terminates the worker, and a start of 3 × `readyTimeoutMs` still times out, so a hung worker on a starved page is killed at most 3 times later. On a page that isn't starved nothing changes. The bus worker's kill and ready timeout work the same way. `blockedAfterMs` and the busy overlay, the restart window (`withinMs`), the healthy run (`healthyAfterMs`) and the backoff stay on wall-clock time.
- eaaa863: A crash loop slower than the restart window now fails. A crash counts toward `supervisor.maxRestarts` when the isolate's healthy run before it (from `ready` to its last heartbeat) was shorter than `supervisor.healthyAfterMs`; a run of `healthyAfterMs` or longer clears the count. The sliding window still applies, and the isolate fails on whichever limit it meets first. Before, an isolate whose crashes took longer to detect than the window allowed restarted without end and never showed its fallback. The bus worker uses the same rule. The backoff grows with the larger of the two counts, Retry clears both, and `isolate:failed`'s message ends with the limit that was met.
- Updated dependencies [d452be7]
- Updated dependencies [abf56ab]
- Updated dependencies [659eefa]
- Updated dependencies [de19016]
- Updated dependencies [f96ad9b]
- Updated dependencies [05e956c]
  - @isoloop/protocol@0.2.0-next.0
  - @isoloop/dom@0.2.0-next.0

## 0.1.0

The first release of the kernel on the page.

- **Contained failures:** each isolate runs on its own worker by default, so one that blocks or crashes doesn't freeze the others.
- **Supervision:** blocked and crashed isolates restart, and one that keeps failing shows a fallback with Retry.
- **Placement as a switch:** add `pool` to a spawn to share a worker and save memory and start-up time. The isolate's code stays the same.
- **UI from workers:** isolates render in their workers, and the kernel applies their changes to the page once per frame.
- **Grants:** each isolate publishes and subscribes only to the topics you allow.
- **A view of it all:** events, state per isolate and pool, and publish and subscribe from the page.
- **Experimental:** `kernel.inspect()`, `kernel.request`, tools for agents (`agents.expose`, `kernel.tools()`) and the dev MCP connection in `@isoloop/host/dev-mcp`.

The changes made during the previews are in the `0.1.0-next.N` sections below.

## 0.1.0-next.12

### Patch Changes

- 2788228: The docs of `lagMs` say what it measures: how late the last beat fired. A blocked worker sends no beat, so it keeps the last beat's value during the block; read `state` and the time since the last beat to see a block in progress. The `isoloop_isolates` tool description says so too.
- 3afc5f8: Each package's homepage on npm is its page on isoloop.dev, and each has search keywords. The public packages' npm descriptions say that they're Isoloop's and what each one does.
- 03d13ef: Each package has a README on npm: what it gives you, how to install it, a small example, and links to its guides and API reference.
- cceac10: When a pool's worker stops responding or fails, every member's crash carries the same one-line message, such as `pool "widgets" restarted: its worker stopped responding (No heartbeat for 10000 ms)`. It names no member, because the kernel can't know which one caused it. It used to blame the first member it checked, and each message wrapped the one before it. A kill through the inspection feed still names the member that was killed.
- Updated dependencies [2788228]
- Updated dependencies [3afc5f8]
  - @isoloop/protocol@0.1.0-next.12
  - @isoloop/dom@0.1.0-next.12

## 0.1.0-next.11

### Patch Changes

- @isoloop/dom@0.1.0-next.11
  - @isoloop/protocol@0.1.0-next.11

## 0.1.0-next.10

### Patch Changes

- b303cb3: TSDoc for every public export of `@isoloop/host`, `@isoloop/host/dev-mcp`, `@isoloop/runtime` and `@isoloop/runtime/testing`, and for the shared types they use (`BusError`, the inspection feed's types, `Grants`, `ErrorCode`, `TopicRef`): a lead sentence, `@param`, `@returns` and `@throws` with their error codes, every config and option field with its default, and examples on `createKernel`, `kernel.request`, `defineIsolate` and `connectDevMCP`. `Kernel`, `KernelConfig`, `IsolateHandle`, `IsolateState` and `CrashReason` are documented for the first time.
- Updated dependencies [8e03048]
- Updated dependencies [b303cb3]
- Updated dependencies [799ca7e]
  - @isoloop/dom@0.1.0-next.10
  - @isoloop/protocol@0.1.0-next.10

## 0.1.0-next.9

### Minor Changes

- e5f3377: The API freeze marks Isoloop's own internals `@internal`, so they leave the public API and its reference: the bus's engine, storage and broker types and its helpers (`Broker`, `TsEngine`, `MemoryStorage`, `LogEngine`, `estimateSize`, `isContracts`, `topicConfig` and the rest), host's `HostRenderBridge`, runtime's `REQUIRES`, vite's `ISOLATES_ID`, `MANIFEST` and `WORKERS_ID`, and the worker DOM and applier in `@isoloop/dom/worker` and `@isoloop/dom/host`. They're still exported for the other `@isoloop/*` packages; app code shouldn't import them. `@isoloop/protocol` and `@isoloop/codec` say they're internal packages in their READMEs.
- 5793b1a: Names settled for the API freeze:
  
  - `@isoloop/vite`: `IsolateManifest`, the type of `isoloop-manifest.json`, is now `BuildManifest`, so it no longer shares a name with host's spawn manifest.
  - `@isoloop/host`: `kernel.request`'s options type is now `KernelRequestOptions` (`key`, `timeoutMs`, `signal`, `via`).
  - `@isoloop/runtime`: exports `RequestOptions` (`key`, `timeoutMs`), the type of `bus.request`'s options. `@isoloop/react` and `@isoloop/preact` re-export it for `useRequest`, in place of their own copies.
  - `@isoloop/balancer`: `createBalancer` takes host's `Kernel`. `KernelLike`, `ManifestLike`, `BeatLike`, `CrashLike`, `FailedLike` and `PoolLike` are no longer exported, and every export is `@experimental`.
  - Marked `@experimental`: consumer groups (`SubscribeOptions.group`, `autoCommit`, `bus.commit`) and request/reply (`bus.request`, `bus.reply`, a topic's `reply` schema, `useRequest`, `RequestOptions`).
- 18972a8: Crash reasons, durability reasons and the durability event are snake_case, like the error codes. The strings changed, so code that compares them needs the new spelling:
  
  - `CrashReason`: `worker-error` is now `worker_error`, `ready-timeout` is `ready_timeout`, `spawn-failed` is `spawn_failed`, `render-fmt-mismatch` is `render_format_mismatch`, `bus-failed` is `bus_failed`, `runtime-too-old` is `runtime_too_old` and `isolate-too-old` is `isolate_too_old`.
  - `DurabilityDegraded`: `another-tab` is now `another_tab`, `no-sync-access` is `no_sync_access` and `open-failed` is `open_failed`.
  - The kernel event `bus:durability-degraded` is now `bus:durability_degraded`.
  
  Option values you write in config, such as `'bottom-right'` or `'last-n'`, keep their kebab-case.

### Patch Changes

- Updated dependencies [e5f3377]
- Updated dependencies [18972a8]
  - @isoloop/dom@0.1.0-next.9
  - @isoloop/protocol@0.1.0-next.9

## 0.1.0-next.8

### Patch Changes

- 6fc09f6: `AgentsConfig.expose`'s TSDoc describes grant patterns as they work: `*` matches one or more characters, dots included. It had described a one-segment `*` and a `>`, which the matcher doesn't have.
- Updated dependencies [c0884d2]
  - @isoloop/dom@0.1.0-next.8
  - @isoloop/protocol@0.1.0-next.8

## 0.1.0-next.7

### Patch Changes

- 3c354e8: A request that the topic's retention removes before the bus delivers it to any subscriber now fails at once with the new error code `dropped`, with the message "the request was dropped: the topic's retention was full; retry or raise retention" (ADR 0018, decision 5). Before, its caller waited out the whole timeout. It applies to `kernel.request` and to an isolate's own `bus.request`; a request already delivered stays its responder's to answer, and retention keeps its meaning. On a topic keeping 100 records, a burst of 1,000 calls at once now gets 100 answers and 900 `dropped`. The dev MCP reports it as a tool error, `dropped: <message>`, and `@isoloop/webmcp` rejects with the `BusError`. Size a tool's topic's retention for its largest burst of calls.
- Updated dependencies [3c354e8]
  - @isoloop/protocol@0.1.0-next.7
  - @isoloop/dom@0.1.0-next.7

## 0.1.0-next.6

### Minor Changes

- 8e04ddf: The dev MCP gains `isoloop_tap { topics, ms?, max? }`, a read: a live sample of the records published to some topics, for `ms` (3 s by default, at most 10 s), stopping early at `max` records (at most 100). It returns `{ records, skipped, ms }`: like the devtools panel's log, a tap gets at most 50 records a second, and `skipped` is how many the bus left out over that, reported once a second, so the last second's count can be missing. `connectDevMCP` answers it with `inspector.tap()` and its `onSkipped`, and ends the tap at `ms`, at `max`, or when the agent cancels or the page disconnects. `isoloop_records` still reads what a topic retains.

### Patch Changes

- Updated dependencies [8e04ddf]
  - @isoloop/protocol@0.1.0-next.6
  - @isoloop/dom@0.1.0-next.6

## 0.1.0-next.5

### Minor Changes

- 080059d: `tap()` on the host's `Inspector` and on `ctx.inspector` takes `onSkipped?: (count: number) => void` (`@experimental`). It gets each count of records the bus left out over `maxPerSec`, at most once a second (ADR 0020, decision 6, amended 2026-11-19). The devtools Log header shows the cap and the total skipped since the log was opened.

### Patch Changes

- @isoloop/dom@0.1.0-next.5
  - @isoloop/protocol@0.1.0-next.5

## 0.1.0-next.4

### Patch Changes

- @isoloop/dom@0.1.0-next.4
  - @isoloop/protocol@0.1.0-next.4

## 0.1.0-next.3

### Minor Changes

- c2ad524: New, `@experimental`: `connectDevMCP(kernel, { token, url?, title? })` from the new entry `@isoloop/host/dev-mcp`, the page side of the dev MCP ([ADR 0018](https://github.com/isoloop/isoloop/blob/main/docs/adr/0018-tools-for-agents.md), decision 8). It dials `isoloop mcp`'s WebSocket (`ws://127.0.0.1:4317` by default) and sends the kernel's exposed tools (`kernel.tools()`). It answers each call with `kernel.request(tool.topic, input, { timeoutMs: tool.timeoutMs, via: 'mcp' })`, aborts the request when the agent cancels, and sends a failure's `BusError` code and message. It keeps retrying while the CLI isn't running, backing off to one try every 30 s, and stops on a wrong token or a bad hello. The returned function disconnects it. Import it behind `if (import.meta.env.DEV)`.
  
  `@isoloop/vite` fails a production build whose output still contains `@isoloop/host/dev-mcp`, unless you pass `isoloop({ allowDevMcp: true })`. An import that is tree-shaken away, or dropped behind `import.meta.env.DEV`, passes.
- 16b3e38: The host can request, and an app can expose tools to agents ([ADR 0018](https://github.com/isoloop/isoloop/blob/main/docs/adr/0018-tools-for-agents.md), decisions 2–6). All of it is `@experimental`.
  
  - `kernel.request(topic, value, { key?, timeoutMs?, signal?, via? })` mirrors `bus.request`: it resolves with the first valid reply, on any requestable topic, and the record carries `req: { from: 'host', id }`, plus `via` when given. It times out after 30 s by default, rejects with the new `BusError` code `aborted` when `signal` aborts, and with the new code `no_responder` at once when no isolate could answer (none with a subscribe grant for the topic, or all of them stopped or `failed`). An isolate that restarts within the timeout still gets the request and can answer it.
  - `createKernel({ agents: { expose: ['markets.quote.v1', 'markets.alerts.*'], timeoutMs? } })` lists the topics agents may call, with grant matchers. A matched topic without `reply`, without `tool`, or with a schema that doesn't make JSON Schema fails the start with `KernelError('not_exposable')`, naming the topic. A pattern that matches nothing warns on the console and emits the new `agents:unmatched` event once.
  - `kernel.tools()` lists the exposed tools: name, title, description, the flags, the input and output JSON Schemas (draft 2020-12, made once at start) and the agent timeout (10 s by default), for the dev MCP and `@isoloop/webmcp` to read.
  - Protocol: a host-to-bus `request` envelope. The run-time JSON Schema module now lives in `@isoloop/protocol`, so the host can use it; `@isoloop/bus` still re-exports it.
- 235d488: New: the dev MCP's own tools (M4a decision 12). `isoloop mcp` now offers, on any page that passes a kernel with `inspect()`:
  
  - reads, always: `isoloop_isolates` (state, pool, lag, time since the last beat, restarts, crash reason, busy time, compositor figures; and the pools), `isoloop_topics` (the bus's state and restart count, each topic's rates, head offset and retained count, each subscription's lag and credit, rejected publishes), `isoloop_records` (a topic's last records, at most 100, as 2 KB previews) and `isoloop_events` (the kernel's recent events, at most 200, each with how long ago it happened), all from `kernel.inspect()` ([ADR 0020](https://github.com/isoloop/isoloop/blob/main/docs/adr/0020-inspection-feed.md));
  - with `--allow-write` only: `isoloop_restart`, `isoloop_kill`, `isoloop_block` (at most 10 s), `isoloop_publish` and `isoloop_request` (any requestable topic, with `via: 'mcp'`). Without the flag they aren't listed.
  
  Every tool takes an optional `page`; the default is the newest page that can answer. The `isoloop_` tool names are reserved: an app tool with one of them isn't listed (topic names can't collide in practice, since they're dotted like `markets.quote.v1`). `connectDevMCP` (`@experimental`) answers these through `kernel.inspect()`, opened on the first call and closed on disconnect, and still accepts a kernel without `inspect()` (it then offers only the app's tools).
- 29f2296: New, `@experimental`: the `inspect` grant, which gives an isolate the inspection feed and its controls ([ADR 0020](https://github.com/isoloop/isoloop/blob/main/docs/adr/0020-inspection-feed.md), decision 6).
  
  - **`grants: { …, inspect: true }`** gives the isolate `ctx.inspector`; without it `ctx.inspector` is `undefined`. An isolate holding it can't be pooled: spawning one into a pool fails with `invalid_config`, because a pool merges its members' grants.
  - **`ctx.inspector`** mirrors the host's `Inspector`, asynchronously: `snapshot()`, `on(fn)`, `records(topic, { last })`, `tap({ topics, maxPerSec? }, fn)`, and the controls `restart(id)`, `kill(id)` and `block(id, ms)`. It runs on a port of its own to the host, never through the bus, so it keeps working while the bus restarts and doesn't appear in the bus figures. The feed reaches the port only while the isolate listens.
  - **The controls:** `restart` calls `kernel.restart`. `kill` ends the isolate's worker as a crash (`worker-error`), so the supervisor restarts it like any other. For a pooled isolate that's the pool's worker, so every member crashes and restarts. The call resolves once the kill is sent. `block` busy-loops the isolate's worker for up to 10 s, so you can watch the heartbeat go late and the supervisor act. After the host `Inspector`'s `close()`, or once `ctx.inspector`'s port has ended, the controls reject, while the last snapshot stays readable. Nothing gates them in production.
  - **The host's `Inspector`** gains the same `tap`, `records`, `restart`, `kill` and `block`.
  - **`heapBytes` is removed** from the beat and the feed's types. Nothing filled it: Chromium has `performance.memory` only on the main thread, not in workers. Memory per isolate comes from the host instead (ADR 0020, decision 4, amended).
  
  The new isolate message (`inspect { port }`) is an addition to the host–isolate seam ([ADR 0012](https://github.com/isoloop/isoloop/blob/main/docs/adr/0012-isolates-built-apart.md)), so under [ADR 0019](https://github.com/isoloop/isoloop/blob/main/docs/adr/0019-versioning-and-releases.md) it ships in a minor. Runtimes before it ignore the message.
- c099c70: New, `@experimental`: `kernel.inspect()` gives an `Inspector` on the inspection feed ([ADR 0020](https://github.com/isoloop/isoloop/blob/main/docs/adr/0020-inspection-feed.md)), the one feed that M4a's dev MCP reads.
  
  - `snapshot()` returns the isolates (as `kernel.isolates()` has them), the pools, the bus (its state, its restart count and the latest `bus:metrics`), and the last 200 kernel events.
  - `on(fn)` delivers events as they happen. Beats and bus metrics are coalesced to about one message a second, with the latest beat per isolate. `close()` stops this inspector's listeners.
  - The kernel always keeps a ring buffer of the last 200 events from its start, so a reader that arrives after a crash still sees it. Everything else costs nothing until a reader listens.
  - Every message is plain, structured-cloneable data in the usual envelope: the `InspectMessage` types and the `isInspectMessage` guard in `@isoloop/protocol`. Readers ignore message types they don't know, so the format can only grow.
- 12e43d0: `kernel.inspect()` now shows each isolate's memory, in Chromium on a cross-origin isolated page (ADR 0020, decision 4). The host measures with `performance.measureUserAgentSpecificMemory()` while a reader listens, at most every 5 s, and gives each isolate its worker's bytes as `memory: { bytes, at }`; a pool's members share their worker's figure (`shared: true`). The snapshot carries it and a new `memory` feed message sends it, to `ctx.inspector` too. Chromium answers at its next garbage collection, so a figure is coarse and can be many seconds old. Without cross-origin isolation, and in Firefox and Safari, there is no figure. `@isoloop/vite`'s existing `crossOriginIsolated: true` makes the dev and preview servers send the headers this needs. To tell workers apart, each one starts from `@isoloop/runtime/worker` with a fragment of its own. `virtual:isoloop/workers` now marks that entry's URL with `#isoloop-entry` for this, and the worker's `ready` reports that it started from it. Workers started from `@isoloop/runtime/bootstrap` directly keep one shared URL and get no memory figure. `@experimental`.

### Patch Changes

- 9137d5e: The bus side of the inspection feed ([ADR 0020](https://github.com/isoloop/isoloop/blob/main/docs/adr/0020-inspection-feed.md), decisions 2 and 3). `bus:metrics` now gives each topic its `head` (the next offset to be written) and `retained` (how many records it still holds). Everything else is the bus side of `kernel.inspect()`, and is `@experimental`:
  
  - Protocol: a host-to-bus `tap` that copies records appended to matching topics onto a dedicated port, at most `maxPerSec` a second (default 50), and counts the rest as `skipped`. A tap is not a consumer: it has no cursor or credit and never shows in `bus:metrics`. A host-to-bus `read` returns a topic's last records (at most 100). Both send `RecordPreview`s: the value as JSON-like text cut to 2,048 characters, with its estimated size in bytes.
  - Bus: `LogEngine` gains `retained(topic)`, covered by the engine conformance suite.
  - Host (internal): the bus controller opens a tap again on each new bus worker after a crash, and keeps the bus restart count.
- Updated dependencies [ce4dc9a]
- Updated dependencies [16b3e38]
- Updated dependencies [ffb3ef3]
- Updated dependencies [fcb9fb5]
- Updated dependencies [9137d5e]
- Updated dependencies [29f2296]
- Updated dependencies [c099c70]
- Updated dependencies [12e43d0]
- Updated dependencies [c519268]
  - @isoloop/protocol@0.1.0-next.3
  - @isoloop/dom@0.1.0-next.3

## 0.1.0-next.2

### Patch Changes

- @isoloop/dom@0.1.0-next.2
  - @isoloop/protocol@0.1.0-next.2

## 0.1.0-next.1

### Patch Changes

- @isoloop/dom@0.1.0-next.1
  - @isoloop/protocol@0.1.0-next.1

## 0.1.0-next.0

### Minor Changes

- 0e0ca1c: The main-thread kernel. `createKernel` loads each isolate into its own worker or a named pool ([ADR 0001](https://github.com/isoloop/isoloop/blob/main/docs/adr/0001-one-worker-per-isolate.md), [ADR 0015](https://github.com/isoloop/isoloop/blob/main/docs/adr/0015-visual-pools.md)) and supervises it: heartbeats, blocked and killed loops, restarts with backoff, and a crash-loop guard (by default, three restarts within a minute, then `failed` until `kernel.restart`). It composites each isolate's surface into a shadow root within a frame budget, owns the URL and routing ([ADR 0002](https://github.com/isoloop/isoloop/blob/main/docs/adr/0002-host-owns-routing.md)), answers host calls, checks each isolate's `requires` against its `[FLOOR, VERSION]` range, and starts and supervises the bus worker. It reports through `isolate:*` and `bus:*` events, `kernel.isolates()` and `kernel.pools()`.
  
  This entry replaces the interim notes written during development with the package as it stands before its first versioned prerelease.
  
  The working notes written before this release are kept as history in [`docs/history/interim-changesets.md`](https://github.com/isoloop/isoloop/blob/main/docs/history/interim-changesets.md).

### Patch Changes

- f37983d: A consumer group no longer loses a record redelivered to a member (#211; ADR 0016, points 10–14). When a member left, its uncommitted records went to the others, and a member's next commit could cover one of them before its handler ran; if that member then stopped (a balancer move, say), nobody got the record again. Every `deliver` now carries a `seq`, counting deliveries to the subscription on its connection from 1, and every `commits` entry carries the highest `seq` settled whole with every delivery before it. A group commit covers only records with `offset ≤ offset` and `seq ≤ seq`, so a record redelivered after the deliveries it settled stays uncovered. Own subscriptions keep the offset rule, and host subscriptions send the same `seq`. `createCommitter`'s `settle` now takes `{ offset, seq }`, and `deliveryPoints` gives each record of a delivery its point.
  
  A consumer group that has a committed offset now resumes after it whatever `from` says: an emptied group rejoining with `from: 'earliest'` no longer replays the topic. `from` applies only before the group's first commit, or after its offsets were dropped with the topic, and a member joining a group that has members takes records from where the group is. Group members don't need `from: 'committed'` to keep their place.
  
  `ctx.bus.commit(record)` settles that record and every one delivered before it on its subscription, and a record delivered before a bus restart no longer commits on the new port.
- Updated dependencies [0e0ca1c]
- Updated dependencies [0e0ca1c]
- Updated dependencies [f37983d]
  - @isoloop/dom@0.1.0-next.0
  - @isoloop/protocol@0.1.0-next.0
