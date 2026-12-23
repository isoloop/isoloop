# @isoloop/protocol

## 0.3.0-next.5

### Minor Changes

- 6850c30: In a pool, members' watches (`ctx.bus.watch` and `useWatch`, `@experimental`) now go through the pool worker's own bus connection instead of each member's port: the bus sends each view once per pool worker, and every member gets only the keys it watches. Values handed to a pool member's `onView` are always deep-frozen, since members share one realm: changing one throws in strict mode. Only plain objects and arrays are frozen, including the plain objects and arrays a `Map` or `Set` holds, keys included; the `Map` or `Set` itself still changes through `set`, `add`, `delete` and `clear`. Typed arrays, `DataView`, `ArrayBuffer`, `Date`, `RegExp` and other objects inside a value are not frozen, nor is an `Error`, whose `cause` is frozen only if the value also reaches it through a plain object, an array, a `Map` or a `Set`. A member whose `onView` hasn't settled within 100 ms is skipped, and gets one view with every key that changed once it settles, so a slow or hidden member doesn't hold the others back. A member's busy time includes its share of applying the views it reads, a view counts as a delivery for suspension only for the members it called, and an error from a member's watch (a refused grant, an `onView` that throws) goes to that member alone. Own workers watch as before.

### Patch Changes

- dd0863a: A burst of records on a watched topic now keeps its pace from start to end (`@experimental` watchers). A view that arrives right after the previous view's `seen` goes out now counts as part of a burst and sends its own `seen` at once. Before, a burst whose second view came one commit interval or more after its first was held to about one view per interval (10 a second with the default 100 ms) until it ended. On a port that only watches, with no subscription beside it, this happened to every burst that followed a quiet spell. Now `ctx.bus.watch` and `kernel.watch` get one view per settled `onView` through the whole burst, and `useWatch` about one per frame of its own thread. Watchers therefore do more work in a burst: more `onView` calls, more messages on the port and, for a visual isolate, more renders. A quiet topic, whose next view comes well after the last `seen` went out, still sends its `seen` with the next commits. A watcher on a loaded thread or behind a slow bus worker can drop back to about one view per interval. WebKit also stayed at about that rate when measured. The figures are in the limits guide (`docs/guide/limits.md`).
- a5f55fd: Freezing a watched value (`@experimental` watchers; in a pool, or with the kernel's `dev: true`) now also walks a `Map` or `Set` that is already frozen, or that was made not extensible while empty: what it holds is frozen like the rest of the value. Before, the walk stopped there and left its entries unfrozen. The walk reads a `Map`'s or `Set`'s entries with the built-in iterators, so a subclass that overrides its iterator can't change what gets frozen. A plain object or array that is already frozen still stops the walk. The `OnView` docs now also say that an `Error`'s `cause` is frozen when the value reaches it through a plain object, an array, a `Map` or a `Set` as well.
- 5a7d249: With the kernel's `dev: true`, a watched value's `Map`s and `Set`s are now walked when the value is frozen (`@experimental` watchers): the plain objects and arrays a `Map` or `Set` holds, keys included, are frozen like the rest of the value, so a change to one of them throws in strict code. Before, a `Map` or `Set` and everything in it were left unfrozen. The `Map` or `Set` itself is still not frozen and changes through `set`, `add`, `delete` and `clear`. Typed arrays, `ArrayBuffer`, `Date`, `RegExp` and other objects stay unfrozen, and so does an `Error`, whose `cause` is frozen only if the value also reaches it through a plain object, an array, a `Map` or a `Set`. A value with no `Map` or `Set` in it is frozen as before, and without `dev` only the values watched in a pool are frozen.

## 0.3.0-next.4

### Patch Changes

- 6262d3e: The `no_responder` doc comment now counts a responder on the host (`kernel.respond` in `@isoloop/host`): the code means the topic has neither a host responder nor a live isolate that could answer it.

## 0.3.0-next.3

No changes in this release.

## 0.3.0-next.2

### Minor Changes

- b9f6908: The bus metrics' watched-topic rows (`TopicWatchMetrics`) gain an optional `snapshotKeys`: how many keys the snapshot map the bus keeps for the topic holds, present while it keeps one (`@experimental`). The devtools watcher table shows each topic's pool member watches beside its watches, and its kept snapshot map with the key count, in words ("kept, 4 keys" or "none kept"). The "showed 1 of every N records" ratio still comes from the `records` and `values` totals, in which a pool's worker counts as one watch.
- 91d2b9a: The inspection feed shows where a scheme isolate's code came from. An isolate whose `src` names a source scheme registered in `KernelConfig.sources` has `source: { scheme, detail }` (`@experimental`) in `kernel.inspect().snapshot()` and over the `inspect` grant, where `detail` is what follows `<scheme>:` in its `src`. An isolate loaded by URL has no `source`. The devtools panel shows it under the isolate's id in the Isolates tab. `kernel.isolates()` is unchanged.
- 0258a50: A source scheme can say what the inspection feed shows as its isolates' source: `SourceScheme.detail(rest)` (`@experimental`) runs on the page and returns the feed's `source.detail`, such as a remote's entry URL. Without it, or when it throws, `detail` is the part of `src` after `<scheme>:`. `KernelConfig.sources` refuses a `detail` that isn't a function with `invalid_config`.
- cfda389: An isolate can be loaded through a source scheme instead of a URL. `KernelConfig.sources` (`@experimental`) registers schemes by name, each with a loader module's URL and plain data: `sources: { mf: { loader, data } }`. A manifest `src` of the form `<scheme>:<rest>`, such as `mf:editor/Editor.isolate`, is then loaded in the isolate's worker by that loader module: the worker imports it once and calls its default export's `load(rest, data)`, which returns the isolate module. Members of a pool share the worker's loader module.
  
  A scheme name starts with a lowercase letter, then lowercase letters, digits and `-`. `http`, `https`, `blob`, `data`, `file` and `isoloop` are reserved, and `createKernel` throws `invalid_config` for them, for a missing loader URL, and for `data` that doesn't survive `structuredClone`. A loader that throws or rejects fails the isolate as a failed import does, with the same restarts.
  
  A `src` such as `mff:editor/Editor.isolate`, a scheme followed by no `//` that isn't registered and isn't one of those URL schemes, makes `spawn` throw `invalid_manifest`, naming the scheme. Before, such a `src` was resolved as a URL and its import failed in the worker. A `src` with `//` after its scheme, such as `chrome-extension://…`, loads as a URL, as before.
  
  Isolate code doesn't change. `@isoloop/host` exports the `SourceScheme` type, and `@isoloop/protocol` the `InitSource` type of the `init` message's new `source` field.
- 022c1e3: The bus can serve a pool's watchers through one connection per pool (`@experimental` watchers). The host's `attach` message gains `pool` and `token` for a pool member, and `hub` for the pool's own watch connection. On that connection, `join` and `leave` messages say which member watches which topic, naming the member and its instance token, and the bus checks each member's subscribe grant at its `join`: a refused member gets `forbidden` while the others carry on. A `join` that arrives before its member's `attach` waits for it, and one from an instance already detached is refused with `not_found`. The bus ends the connection's watch of a topic when its last member leaves. A member that suspends sleeps on the keys it had joined, under its own id. The watcher figures in `bus:metrics` gain `members`, the number of member watches on a topic, while each pool connection counts as one watch.
- bcb34ba: Each pool worker now gets a bus connection of its own for its members' watches (`@experimental` watchers). The host opens it when the pool's worker starts, sends its port to the worker in a new `hub` message before the first member's `init`, and detaches it when the worker ends; after a bus restart the worker gets a new port in a `hub` message with `reattach`. Own workers get none. Each start of a pool member is a new instance with a token of its own: the host sends it in the member's `attach` with the pool's name and in its `init` (new `token` field), and keeps it when the member is reattached after a bus restart. In `bus:metrics`, the row of `ports` for a pool's connection carries `hub` with the pool's name.
- 7c74e8e: Waking a suspended isolate that watches a topic no longer reads the topic's whole retained log again (`@experimental` watchers). The bus keeps a topic's snapshot map past the 5 s grace while a suspended isolate, visual or headless, had a watch on it, and each snapshot now first brings the map up to date, from where it was last read to the tail. A woken watcher's snapshot costs the topic's keys plus the records published since, whatever the length of the log. A bus restart still starts with no map. The host's `detach` message gains `suspended`, sent when an isolate suspends.
- 6c985e0: With the kernel's `dev: true`, the values a watch hands over are deep-frozen before `onView` runs, in an isolate's own worker (`ctx.bus.watch`, `useWatch`) and on the host (`kernel.watch`), so a change to one throws in strict code. Without `dev` they stay unfrozen, as before. Typed arrays and `DataView` are skipped, and `ArrayBuffer`, `Map`, `Set` and `Date` are not frozen, so they can still change: treat watched values as read-only. `@isoloop/protocol` exports the helper as `deepFreeze` (`@internal`) and `WatchesOptions` takes it as a `freeze` hook.

## 0.3.0-next.1

### Minor Changes

- 1dd1d0a: The bus groups records into fewer deliveries while a stream is busy. A subscription that got nothing in the last millisecond gets a new record at once, as before. Once it has been sent something, records that arrive within the window wait for the window's end, or until 64 are ready, and reach its handler together in one delivery. A lone record, such as one published by a click, isn't delayed. On a stream that stays busy, browsers stretch the window to about 4 ms, because they raise a timer set from inside another timer to at least 4 ms after a few rounds.
  
  Records still reach each handler one at a time, in order, with the same offsets; what changes is that several can arrive in the same task. Code that expects one handler call per `publish`, or reads a record straight after its `publish` settles, may see it a few milliseconds later than before.
  
  `KernelConfig.bus.delivery` (`@experimental`) sets the window and the cap: `{ windowMs, max }`, defaults 1 ms and 64. `windowMs: 0` delivers every record as soon as it's appended, as before. `@isoloop/host` and `@isoloop/protocol` export its `DeliveryConfig` type.
- 7b5d631: The bus counts its deliveries. Each row of `BusMetrics.subscriptions` (and so the inspection feed's `metrics` message) has `deliveriesPerSec` and `recordsPerDelivery`, averaged over the last sample (a consumer group has one row for all its members), and `BusMetrics.ports` counts `deliver`, `publish`, `publishes`, `result` and `results` messages a second on each isolate's port. All of these are `@experimental`. `InspectBus.delivery` carries `{ windowMs, max }` when `KernelConfig.bus.delivery` was set, and is absent otherwise. When it is present, the devtools Bus tab shows "Delivery: window N ms, cap M (set in KernelConfig)" and two columns on the Subscriptions rows, deliveries a second and records per delivery; without it the tab looks as before.
- 55ee397: Publishes made together reach the bus as one message; each still settles on its own. The publishes an isolate makes in one microtask, such as a loop of `ctx.bus.publish` calls, go out as one message, and the bus answers the ones it settles together in one reply. A lone publish goes out as before. Each record is still checked, appended and answered on its own and in order, so a record that fails its schema rejects only its own `publish`. While contracts load, each record counts against the 1,000-call buffer as if it were sent alone.

## 0.3.0-next.0

### Minor Changes

- The first 0.3 preview, with the same code as 0.2.0, so `@isoloop/*@next` is never older than `@isoloop/*@latest`.

## 0.2.0

### Minor Changes

- d452be7: breaking: `ctx.bus.publish` and `kernel.publish` take the value first and the key in an options object, like `request`, `reply` and `usePublish`: `publish(topic, value, { key? })` instead of `publish(topic, { value, key? })`. `npx isoloop@latest migrate` rewrites the calls it can prove are Isoloop's and marks the ones it can't with a `// isoloop-migrate:` comment; see [From 0.1 to 0.2](https://isoloop.dev/docs/getting-started/#from-01-to-02). An isolate built apart and stamped below 0.2 by `defineIsolate` still gets the old `ctx.bus.publish(topic, { value, key? })` in 0.2, deprecated, with a warning on its first call when the kernel has `dev: true`. `kernel.publish` changes at once. The record on the bus is unchanged.
- 659eefa: `kernel.watch(topic, onView, { keys? })` reads a topic's current value per key from the host, instead of its stream. It is experimental.
  
  - It takes the same arguments as `ctx.bus.watch`: `onView(view, changed)` gets a snapshot first, then the keys that changed, and the next view waits until `onView` returns or its promise settles.
  - The host's watches on one topic share one watch on the bus, on the union of their keys.
  - After a bus restart a persistent topic keeps its values. A memory topic the restart lost comes back empty, with every key it had in `changed`.
  - It throws without `KernelConfig.contracts`, as `kernel.subscribe` does.
  - `@isoloop/host` exports the `OnView` and `WatchOptions` types.
  - The watch logic moved from `@isoloop/runtime` to `@isoloop/protocol`, so the host and the isolate share it; `ctx.bus.watch` behaves as before.
- de19016: The bus metrics and the devtools panel show watched topics. These figures are experimental.
  
  - Each topic row in `BusMetrics` gains `watch` once the topic has had a watch: the watches on it now, the distinct keys they hold, the transport (`'messages'`), and the records appended while each watch was on the topic and the values sent to watches, since the bus worker started. The host's watches are counted with the isolates'.
  - The devtools bus view lists watched topics under the topics table, with how many of the topic's records each watch showed, in words, such as "showed 1 of every 40 records on the topic".
- f96ad9b: The bus port gains the messages for watchers. These messages are experimental.
  
  - `watch` and `unwatch` go from an isolate to the bus, and `view` from the bus to an isolate. A watcher reads the current value per key instead of the stream.
  - `commits` gains an optional `seen`, the highest view settled per watch.
  - The types `WatchKey` and `ViewValue` are new.
  - `PROTOCOL` stays `{ v: 1, min: 1 }`, since the additions are new message types and an optional field.
  - `@isoloop/bus` and `@isoloop/runtime` build against the new message types.
- 05e956c: `ctx.bus.watch(topic, onView, { keys? })` reads a topic's current value per key instead of its stream. It is experimental.
  
  - `onView(view, changed)` first gets a snapshot, the newest retained value of each key it watches, then the keys that changed. Values in between are skipped, so code that needs every record keeps `subscribe`.
  - Records with no key share the key `null`. A key leaves the view when retention removes its newest record.
  - Several watches on one topic share one watch on the bus, and each `onView` gets only its own keys. The next view waits until every `onView` on it has settled.
  - After a bus restart a watch carries on by itself. A memory topic the restart lost comes back as an empty view.
  - A large snapshot arrives in parts: every `view` message but the last has `more: true`, and `onView` runs once, after the last.
  - `createTestContext` gives `ctx.bus.watch`, and `watches()` lists the open ones.

## 0.2.0-next.2

No changes in this release.

## 0.2.0-next.1

No changes in this release.

## 0.2.0-next.0

### Minor Changes

- d452be7: breaking: `ctx.bus.publish` and `kernel.publish` take the value first and the key in an options object, like `request`, `reply` and `usePublish`: `publish(topic, value, { key? })` instead of `publish(topic, { value, key? })`. `npx isoloop@latest migrate` rewrites the calls it can prove are Isoloop's and marks the ones it can't with a `// isoloop-migrate:` comment; see [From 0.1 to 0.2](https://isoloop.dev/docs/getting-started/#from-01-to-02). An isolate built apart and stamped below 0.2 by `defineIsolate` still gets the old `ctx.bus.publish(topic, { value, key? })` in 0.2, deprecated, with a warning on its first call when the kernel has `dev: true`. `kernel.publish` changes at once. The record on the bus is unchanged.
- 659eefa: `kernel.watch(topic, onView, { keys? })` reads a topic's current value per key from the host, instead of its stream. It is experimental.
  
  - It takes the same arguments as `ctx.bus.watch`: `onView(view, changed)` gets a snapshot first, then the keys that changed, and the next view waits until `onView` returns or its promise settles.
  - The host's watches on one topic share one watch on the bus, on the union of their keys.
  - After a bus restart a persistent topic keeps its values. A memory topic the restart lost comes back empty, with every key it had in `changed`.
  - It throws without `KernelConfig.contracts`, as `kernel.subscribe` does.
  - `@isoloop/host` exports the `OnView` and `WatchOptions` types.
  - The watch logic moved from `@isoloop/runtime` to `@isoloop/protocol`, so the host and the isolate share it; `ctx.bus.watch` behaves as before.
- de19016: The bus metrics and the devtools panel show watched topics. These figures are experimental.
  
  - Each topic row in `BusMetrics` gains `watch` once the topic has had a watch: the watches on it now, the distinct keys they hold, the transport (`'messages'`), and the records appended while each watch was on the topic and the values sent to watches, since the bus worker started. The host's watches are counted with the isolates'.
  - The devtools bus view lists watched topics under the topics table, with how many of the topic's records each watch showed, in words, such as "showed 1 of every 40 records on the topic".
- f96ad9b: The bus port gains the messages for watchers. These messages are experimental.
  
  - `watch` and `unwatch` go from an isolate to the bus, and `view` from the bus to an isolate. A watcher reads the current value per key instead of the stream.
  - `commits` gains an optional `seen`, the highest view settled per watch.
  - The types `WatchKey` and `ViewValue` are new.
  - `PROTOCOL` stays `{ v: 1, min: 1 }`, since the additions are new message types and an optional field.
  - `@isoloop/bus` and `@isoloop/runtime` build against the new message types.
- 05e956c: `ctx.bus.watch(topic, onView, { keys? })` reads a topic's current value per key instead of its stream. It is experimental.
  
  - `onView(view, changed)` first gets a snapshot, the newest retained value of each key it watches, then the keys that changed. Values in between are skipped, so code that needs every record keeps `subscribe`.
  - Records with no key share the key `null`. A key leaves the view when retention removes its newest record.
  - Several watches on one topic share one watch on the bus, and each `onView` gets only its own keys. The next view waits until every `onView` on it has settled.
  - After a bus restart a watch carries on by itself. A memory topic the restart lost comes back as an empty view.
  - A large snapshot arrives in parts: every `view` message but the last has `more: true`, and `onView` runs once, after the last.
  - `createTestContext` gives `ctx.bus.watch`, and `watches()` lists the open ones.

## 0.1.0

The first release. An internal package: app code never imports it, and its API carries no semver promise of its own.

- The message, event and error types that the kernel, the bus and isolates exchange.

The changes made during the previews are in the `0.1.0-next.N` sections below.

## 0.1.0-next.12

### Patch Changes

- 2788228: The docs of `lagMs` say what it measures: how late the last beat fired. A blocked worker sends no beat, so it keeps the last beat's value during the block; read `state` and the time since the last beat to see a block in progress. The `isoloop_isolates` tool description says so too.
- 3afc5f8: Each package's homepage on npm is its page on isoloop.dev, and each has search keywords. The public packages' npm descriptions say that they're Isoloop's and what each one does.

## 0.1.0-next.11

No changes in this release.

## 0.1.0-next.10

### Patch Changes

- b303cb3: TSDoc for every public export of `@isoloop/host`, `@isoloop/host/dev-mcp`, `@isoloop/runtime` and `@isoloop/runtime/testing`, and for the shared types they use (`BusError`, the inspection feed's types, `Grants`, `ErrorCode`, `TopicRef`): a lead sentence, `@param`, `@returns` and `@throws` with their error codes, every config and option field with its default, and examples on `createKernel`, `kernel.request`, `defineIsolate` and `connectDevMCP`. `Kernel`, `KernelConfig`, `IsolateHandle`, `IsolateState` and `CrashReason` are documented for the first time.
- 799ca7e: The React and Preact adapters' doc comments are complete: each export says what it does, its parameters, what it returns and the error codes it rejects with, and `defineIsolate` has an example. `RouteValue` documents each field.

## 0.1.0-next.9

### Minor Changes

- 18972a8: Crash reasons, durability reasons and the durability event are snake_case, like the error codes. The strings changed, so code that compares them needs the new spelling:
  
  - `CrashReason`: `worker-error` is now `worker_error`, `ready-timeout` is `ready_timeout`, `spawn-failed` is `spawn_failed`, `render-fmt-mismatch` is `render_format_mismatch`, `bus-failed` is `bus_failed`, `runtime-too-old` is `runtime_too_old` and `isolate-too-old` is `isolate_too_old`.
  - `DurabilityDegraded`: `another-tab` is now `another_tab`, `no-sync-access` is `no_sync_access` and `open-failed` is `open_failed`.
  - The kernel event `bus:durability-degraded` is now `bus:durability_degraded`.
  
  Option values you write in config, such as `'bottom-right'` or `'last-n'`, keep their kebab-case.

### Patch Changes

- e5f3377: The API freeze marks Isoloop's own internals `@internal`, so they leave the public API and its reference: the bus's engine, storage and broker types and its helpers (`Broker`, `TsEngine`, `MemoryStorage`, `LogEngine`, `estimateSize`, `isContracts`, `topicConfig` and the rest), host's `HostRenderBridge`, runtime's `REQUIRES`, vite's `ISOLATES_ID`, `MANIFEST` and `WORKERS_ID`, and the worker DOM and applier in `@isoloop/dom/worker` and `@isoloop/dom/host`. They're still exported for the other `@isoloop/*` packages; app code shouldn't import them. `@isoloop/protocol` and `@isoloop/codec` say they're internal packages in their READMEs.

## 0.1.0-next.8

No changes in this release.

## 0.1.0-next.7

### Minor Changes

- 3c354e8: A request that the topic's retention removes before the bus delivers it to any subscriber now fails at once with the new error code `dropped`, with the message "the request was dropped: the topic's retention was full; retry or raise retention" (ADR 0018, decision 5). Before, its caller waited out the whole timeout. It applies to `kernel.request` and to an isolate's own `bus.request`; a request already delivered stays its responder's to answer, and retention keeps its meaning. On a topic keeping 100 records, a burst of 1,000 calls at once now gets 100 answers and 900 `dropped`. The dev MCP reports it as a tool error, `dropped: <message>`, and `@isoloop/webmcp` rejects with the `BusError`. Size a tool's topic's retention for its largest burst of calls.

## 0.1.0-next.6

### Patch Changes

- 8e04ddf: The dev MCP gains `isoloop_tap { topics, ms?, max? }`, a read: a live sample of the records published to some topics, for `ms` (3 s by default, at most 10 s), stopping early at `max` records (at most 100). It returns `{ records, skipped, ms }`: like the devtools panel's log, a tap gets at most 50 records a second, and `skipped` is how many the bus left out over that, reported once a second, so the last second's count can be missing. `connectDevMCP` answers it with `inspector.tap()` and its `onSkipped`, and ends the tap at `ms`, at `max`, or when the agent cancels or the page disconnects. `isoloop_records` still reads what a topic retains.

## 0.1.0-next.5

No changes in this release.

## 0.1.0-next.4

No changes in this release.

## 0.1.0-next.3

### Minor Changes

- ce4dc9a: A consumer-group member that stops partway through a delivery now keeps the records it settled (ADR 0016, point 17). A commit entry carries `partial`, how many records of the next delivery are settled, in the order they arrived, and the broker covers those too. Before, a commit covered a delivery only once all its records were settled. So a member that crashed partway through a batch had its settled records sent again, and a record that crashed every member it reached, once settled, came back until the kernel gave up on all of them.
- 16b3e38: The host can request, and an app can expose tools to agents ([ADR 0018](https://github.com/isoloop/isoloop/blob/main/docs/adr/0018-tools-for-agents.md), decisions 2–6). All of it is `@experimental`.
  
  - `kernel.request(topic, value, { key?, timeoutMs?, signal?, via? })` mirrors `bus.request`: it resolves with the first valid reply, on any requestable topic, and the record carries `req: { from: 'host', id }`, plus `via` when given. It times out after 30 s by default, rejects with the new `BusError` code `aborted` when `signal` aborts, and with the new code `no_responder` at once when no isolate could answer (none with a subscribe grant for the topic, or all of them stopped or `failed`). An isolate that restarts within the timeout still gets the request and can answer it.
  - `createKernel({ agents: { expose: ['markets.quote.v1', 'markets.alerts.*'], timeoutMs? } })` lists the topics agents may call, with grant matchers. A matched topic without `reply`, without `tool`, or with a schema that doesn't make JSON Schema fails the start with `KernelError('not_exposable')`, naming the topic. A pattern that matches nothing warns on the console and emits the new `agents:unmatched` event once.
  - `kernel.tools()` lists the exposed tools: name, title, description, the flags, the input and output JSON Schemas (draft 2020-12, made once at start) and the agent timeout (10 s by default), for the dev MCP and `@isoloop/webmcp` to read.
  - Protocol: a host-to-bus `request` envelope. The run-time JSON Schema module now lives in `@isoloop/protocol`, so the host can use it; `@isoloop/bus` still re-exports it.
- fcb9fb5: A requestable topic can describe itself as a tool for agents: `topic(name, { …, reply, tool: { title?, description, readOnly, consequential?, untrustedContent? } })` ([ADR 0018](https://github.com/isoloop/isoloop/blob/main/docs/adr/0018-tools-for-agents.md), decision 1). `description` and `readOnly` are required, and `tool` without `reply` is a type error. Agents are offered only the topics the app lists in `agents.expose`. `tool` stays on the host and isn't part of the topic config the bus compares.
  
  Request records can carry `req.via` (`'mcp' | 'webmcp' | 'builder'`), the agent transport that made the call, with `isRecordReq` and `isRequestVia` guards. Persistent topics keep it. It's self-declared, so a handler may log or refuse by it but must never authorize by it. All of it is `@experimental`.
- 9137d5e: The bus side of the inspection feed ([ADR 0020](https://github.com/isoloop/isoloop/blob/main/docs/adr/0020-inspection-feed.md), decisions 2 and 3). `bus:metrics` now gives each topic its `head` (the next offset to be written) and `retained` (how many records it still holds). Everything else is the bus side of `kernel.inspect()`, and is `@experimental`:
  
  - Protocol: a host-to-bus `tap` that copies records appended to matching topics onto a dedicated port, at most `maxPerSec` a second (default 50), and counts the rest as `skipped`. A tap is not a consumer: it has no cursor or credit and never shows in `bus:metrics`. A host-to-bus `read` returns a topic's last records (at most 100). Both send `RecordPreview`s: the value as JSON-like text cut to 2,048 characters, with its estimated size in bytes.
  - Bus: `LogEngine` gains `retained(topic)`, covered by the engine conformance suite.
  - Host (internal): the bus controller opens a tap again on each new bus worker after a crash, and keeps the bus restart count.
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
- c519268: A runtime message for the inspection feed's block control ([ADR 0020](https://github.com/isoloop/isoloop/blob/main/docs/adr/0020-inspection-feed.md), decision 4), `@experimental`. A host-to-isolate `block { ms }` busy-loops the isolate's worker for `ms`, cut to `MAX_BLOCK_MS` (10 s), so a developer can watch containment work: the beat goes late and the supervisor acts as it would for a stuck isolate. For a pool member it blocks the whole worker, and the time is billed to that member's `busyMs`. The host sends it only for inspect access; runtimes before this one ignore it.

### Patch Changes

- ffb3ef3: New: `isoloop mcp`, the dev MCP server ([ADR 0018](https://github.com/isoloop/isoloop/blob/main/docs/adr/0018-tools-for-agents.md), decision 8). An agent runs it over stdio (`claude mcp add isoloop -- npx isoloop mcp`), and pages in development connect to its WebSocket on `ws://127.0.0.1:4317` (`--port`). Each connected page's exposed tools (`kernel.tools()`) become MCP tools under their topic names, with their JSON Schemas and annotations (`readOnlyHint`, `destructiveHint` for `consequential`, and a description sentence for `untrustedContent`). Tools that change something (`readOnly: false`) are offered only with `--allow-write`. `isoloop_pages` lists the connected pages, and every tool takes an optional `page`; the default is the newest page that exposes it. A page is accepted only from an `Origin` matching `--origin` (default `http://localhost:*`) and with the run's token, printed on stderr or fixed through `ISOLOOP_MCP_TOKEN`. The page side is `connectDevMCP` from `@isoloop/host/dev-mcp`.
  
  `@isoloop/protocol` gets the page wire's types, internal.

## 0.1.0-next.2

No changes in this release.

## 0.1.0-next.1

No changes in this release.

## 0.1.0-next.0

### Minor Changes

- 0e0ca1c: The wire protocol every Isoloop package shares: the message envelopes and guards for the host, isolate and bus ports, the error codes and `BusError`, grants, the kernel's events, the system topics (route, control), and the version helpers the host uses to check an isolate's `requires` against its supported range ([ADR 0012](https://github.com/isoloop/isoloop/blob/main/docs/adr/0012-isolates-built-apart.md)).
  
  This entry replaces the interim notes written during development with the package as it stands before its first versioned prerelease.
  
  The working notes written before this release are kept as history in [`docs/history/interim-changesets.md`](https://github.com/isoloop/isoloop/blob/main/docs/history/interim-changesets.md).
- f37983d: A consumer group no longer loses a record redelivered to a member (#211; ADR 0016, points 10–14). When a member left, its uncommitted records went to the others, and a member's next commit could cover one of them before its handler ran; if that member then stopped (a balancer move, say), nobody got the record again. Every `deliver` now carries a `seq`, counting deliveries to the subscription on its connection from 1, and every `commits` entry carries the highest `seq` settled whole with every delivery before it. A group commit covers only records with `offset ≤ offset` and `seq ≤ seq`, so a record redelivered after the deliveries it settled stays uncovered. Own subscriptions keep the offset rule, and host subscriptions send the same `seq`. `createCommitter`'s `settle` now takes `{ offset, seq }`, and `deliveryPoints` gives each record of a delivery its point.
  
  A consumer group that has a committed offset now resumes after it whatever `from` says: an emptied group rejoining with `from: 'earliest'` no longer replays the topic. `from` applies only before the group's first commit, or after its offsets were dropped with the topic, and a member joining a group that has members takes records from where the group is. Group members don't need `from: 'committed'` to keep their place.
  
  `ctx.bus.commit(record)` settles that record and every one delivered before it on its subscription, and a record delivered before a bus restart no longer commits on the new port.
