# @isoloop/runtime

## 0.3.0-next.5

### Minor Changes

- 6850c30: In a pool, members' watches (`ctx.bus.watch` and `useWatch`, `@experimental`) now go through the pool worker's own bus connection instead of each member's port: the bus sends each view once per pool worker, and every member gets only the keys it watches. Values handed to a pool member's `onView` are always deep-frozen, since members share one realm: changing one throws in strict mode. Only plain objects and arrays are frozen, including the plain objects and arrays a `Map` or `Set` holds, keys included; the `Map` or `Set` itself still changes through `set`, `add`, `delete` and `clear`. Typed arrays, `DataView`, `ArrayBuffer`, `Date`, `RegExp` and other objects inside a value are not frozen, nor is an `Error`, whose `cause` is frozen only if the value also reaches it through a plain object, an array, a `Map` or a `Set`. A member whose `onView` hasn't settled within 100 ms is skipped, and gets one view with every key that changed once it settles, so a slow or hidden member doesn't hold the others back. A member's busy time includes its share of applying the views it reads, a view counts as a delivery for suspension only for the members it called, and an error from a member's watch (a refused grant, an `onView` that throws) goes to that member alone. Own workers watch as before.

### Patch Changes

- dd0863a: A burst of records on a watched topic now keeps its pace from start to end (`@experimental` watchers). A view that arrives right after the previous view's `seen` goes out now counts as part of a burst and sends its own `seen` at once. Before, a burst whose second view came one commit interval or more after its first was held to about one view per interval (10 a second with the default 100 ms) until it ended. On a port that only watches, with no subscription beside it, this happened to every burst that followed a quiet spell. Now `ctx.bus.watch` and `kernel.watch` get one view per settled `onView` through the whole burst, and `useWatch` about one per frame of its own thread. Watchers therefore do more work in a burst: more `onView` calls, more messages on the port and, for a visual isolate, more renders. A quiet topic, whose next view comes well after the last `seen` went out, still sends its `seen` with the next commits. A watcher on a loaded thread or behind a slow bus worker can drop back to about one view per interval. WebKit also stayed at about that rate when measured. The figures are in the limits guide (`docs/guide/limits.md`).
- 6d82659: Docs only (`@experimental` watchers). `useWatch`'s TSDoc now says that the next view waits for the next frame of the isolate's worker after the render commits, and that the values are deep-frozen in a pool, and everywhere with the kernel's `dev: true`. `ctx.bus.watch`'s TSDoc now says that a pool member whose `onView` hasn't settled 100 ms after a view is skipped and later gets one view with every key that changed, and that a woken isolate's watches start again from a snapshot.
- a5f55fd: Freezing a watched value (`@experimental` watchers; in a pool, or with the kernel's `dev: true`) now also walks a `Map` or `Set` that is already frozen, or that was made not extensible while empty: what it holds is frozen like the rest of the value. Before, the walk stopped there and left its entries unfrozen. The walk reads a `Map`'s or `Set`'s entries with the built-in iterators, so a subclass that overrides its iterator can't change what gets frozen. A plain object or array that is already frozen still stops the walk. The `OnView` docs now also say that an `Error`'s `cause` is frozen when the value reaches it through a plain object, an array, a `Map` or a `Set` as well.
- 5a7d249: With the kernel's `dev: true`, a watched value's `Map`s and `Set`s are now walked when the value is frozen (`@experimental` watchers): the plain objects and arrays a `Map` or `Set` holds, keys included, are frozen like the rest of the value, so a change to one of them throws in strict code. Before, a `Map` or `Set` and everything in it were left unfrozen. The `Map` or `Set` itself is still not frozen and changes through `set`, `add`, `delete` and `clear`. Typed arrays, `ArrayBuffer`, `Date`, `RegExp` and other objects stay unfrozen, and so does an `Error`, whose `cause` is frozen only if the value also reaches it through a plain object, an array, a `Map` or a `Set`. A value with no `Map` or `Set` in it is frozen as before, and without `dev` only the values watched in a pool are frozen.
- Updated dependencies [dd0863a]
- Updated dependencies [a5f55fd]
- Updated dependencies [5a7d249]
- Updated dependencies [6850c30]
  - @isoloop/protocol@0.3.0-next.5
  - @isoloop/dom@0.3.0-next.5

## 0.3.0-next.4

### Patch Changes

- bca2205: The docs for `bus.request`, `useRequest` and `kernel.request` now say that the first reply the bus receives settles the request, valid or not. They said the first valid reply wins, but a reply that fails the `reply` schema settles it too: the caller gets `reply_invalid`, and later replies get `already_replied`.
- 91547b3: A cross-origin isolate module that loads and then throws while it evaluates no longer crashes with the CORS hint "(a cross-origin isolate needs CORS headers; see docs/guide/hosting.md)" after its error. The hint now follows only a failure to fetch the module, which the browser reports as a `TypeError` worded as a loader error, so the crash message shows the module's own error on its own. When a browser words a failed fetch in a way the runtime doesn't recognise, the crash message gives the browser's error without the hint.
- 452715e: After a bus restart, an isolate no longer sends the new bus a reply to a record the old bus delivered. Such a reply named its request by offset, and a memory topic numbers its records from 0 again, so it could answer another request delivered to the same isolate at that offset, with no error. The bus client now drops it, both when the old bus never answered it and when a handler makes it after the restart, and `bus.reply` resolves for it with no error. A request delivered again is answered again by its handler.
- Updated dependencies [6262d3e]
  - @isoloop/protocol@0.3.0-next.4
  - @isoloop/dom@0.3.0-next.4

## 0.3.0-next.3

### Patch Changes

- @isoloop/dom@0.3.0-next.3
  - @isoloop/protocol@0.3.0-next.3

## 0.3.0-next.2

### Minor Changes

- cfda389: An isolate can be loaded through a source scheme instead of a URL. `KernelConfig.sources` (`@experimental`) registers schemes by name, each with a loader module's URL and plain data: `sources: { mf: { loader, data } }`. A manifest `src` of the form `<scheme>:<rest>`, such as `mf:editor/Editor.isolate`, is then loaded in the isolate's worker by that loader module: the worker imports it once and calls its default export's `load(rest, data)`, which returns the isolate module. Members of a pool share the worker's loader module.
  
  A scheme name starts with a lowercase letter, then lowercase letters, digits and `-`. `http`, `https`, `blob`, `data`, `file` and `isoloop` are reserved, and `createKernel` throws `invalid_config` for them, for a missing loader URL, and for `data` that doesn't survive `structuredClone`. A loader that throws or rejects fails the isolate as a failed import does, with the same restarts.
  
  A `src` such as `mff:editor/Editor.isolate`, a scheme followed by no `//` that isn't registered and isn't one of those URL schemes, makes `spawn` throw `invalid_manifest`, naming the scheme. Before, such a `src` was resolved as a URL and its import failed in the worker. A `src` with `//` after its scheme, such as `chrome-extension://…`, loads as a URL, as before.
  
  Isolate code doesn't change. `@isoloop/host` exports the `SourceScheme` type, and `@isoloop/protocol` the `InitSource` type of the `init` message's new `source` field.
- bcb34ba: Each pool worker now gets a bus connection of its own for its members' watches (`@experimental` watchers). The host opens it when the pool's worker starts, sends its port to the worker in a new `hub` message before the first member's `init`, and detaches it when the worker ends; after a bus restart the worker gets a new port in a `hub` message with `reattach`. Own workers get none. Each start of a pool member is a new instance with a token of its own: the host sends it in the member's `attach` with the pool's name and in its `init` (new `token` field), and keeps it when the member is reattached after a bus restart. In `bus:metrics`, the row of `ports` for a pool's connection carries `hub` with the pool's name.
- 6c985e0: With the kernel's `dev: true`, the values a watch hands over are deep-frozen before `onView` runs, in an isolate's own worker (`ctx.bus.watch`, `useWatch`) and on the host (`kernel.watch`), so a change to one throws in strict code. Without `dev` they stay unfrozen, as before. Typed arrays and `DataView` are skipped, and `ArrayBuffer`, `Map`, `Set` and `Date` are not frozen, so they can still change: treat watched values as read-only. `@isoloop/protocol` exports the helper as `deepFreeze` (`@internal`) and `WatchesOptions` takes it as a `freeze` hook.

### Patch Changes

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

- 55ee397: Publishes made together reach the bus as one message; each still settles on its own. The publishes an isolate makes in one microtask, such as a loop of `ctx.bus.publish` calls, go out as one message, and the bus answers the ones it settles together in one reply. A lone publish goes out as before. Each record is still checked, appended and answered on its own and in order, so a record that fails its schema rejects only its own `publish`. While contracts load, each record counts against the 1,000-call buffer as if it were sent alone.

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
- 659eefa: `kernel.watch(topic, onView, { keys? })` reads a topic's current value per key from the host, instead of its stream. It is experimental.
  
  - It takes the same arguments as `ctx.bus.watch`: `onView(view, changed)` gets a snapshot first, then the keys that changed, and the next view waits until `onView` returns or its promise settles.
  - The host's watches on one topic share one watch on the bus, on the union of their keys.
  - After a bus restart a persistent topic keeps its values. A memory topic the restart lost comes back empty, with every key it had in `changed`.
  - It throws without `KernelConfig.contracts`, as `kernel.subscribe` does.
  - `@isoloop/host` exports the `OnView` and `WatchOptions` types.
  - The watch logic moved from `@isoloop/runtime` to `@isoloop/protocol`, so the host and the isolate share it; `ctx.bus.watch` behaves as before.
- 05e956c: `ctx.bus.watch(topic, onView, { keys? })` reads a topic's current value per key instead of its stream. It is experimental.
  
  - `onView(view, changed)` first gets a snapshot, the newest retained value of each key it watches, then the keys that changed. Values in between are skipped, so code that needs every record keeps `subscribe`.
  - Records with no key share the key `null`. A key leaves the view when retention removes its newest record.
  - Several watches on one topic share one watch on the bus, and each `onView` gets only its own keys. The next view waits until every `onView` on it has settled.
  - After a bus restart a watch carries on by itself. A memory topic the restart lost comes back as an empty view.
  - A large snapshot arrives in parts: every `view` message but the last has `more: true`, and `onView` runs once, after the last.
  - `createTestContext` gives `ctx.bus.watch`, and `watches()` lists the open ones.

### Patch Changes

- f6c5820: The `bus_unavailable` error for too many calls waiting now says what to do: "Too many bus calls waiting for an answer (limit 1,000): await publishes or keep fewer in flight". It names the actual limit. Only the message changed, not the code.
- f96ad9b: The bus port gains the messages for watchers. These messages are experimental.
  
  - `watch` and `unwatch` go from an isolate to the bus, and `view` from the bus to an isolate. A watcher reads the current value per key instead of the stream.
  - `commits` gains an optional `seen`, the highest view settled per watch.
  - The types `WatchKey` and `ViewValue` are new.
  - `PROTOCOL` stays `{ v: 1, min: 1 }`, since the additions are new message types and an optional field.
  - `@isoloop/bus` and `@isoloop/runtime` build against the new message types.
- 165b28b: - The docs of `useWatch` and `ctx.bus.watch` now say to use `subscribe` to get every record. `useTopic` shows only the newest value, so it doesn't get every record either.
  - The docs of `useTopic` say that every record reaches the isolate, and point to `useWatch` for showing the current value per key.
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
- 659eefa: `kernel.watch(topic, onView, { keys? })` reads a topic's current value per key from the host, instead of its stream. It is experimental.
  
  - It takes the same arguments as `ctx.bus.watch`: `onView(view, changed)` gets a snapshot first, then the keys that changed, and the next view waits until `onView` returns or its promise settles.
  - The host's watches on one topic share one watch on the bus, on the union of their keys.
  - After a bus restart a persistent topic keeps its values. A memory topic the restart lost comes back empty, with every key it had in `changed`.
  - It throws without `KernelConfig.contracts`, as `kernel.subscribe` does.
  - `@isoloop/host` exports the `OnView` and `WatchOptions` types.
  - The watch logic moved from `@isoloop/runtime` to `@isoloop/protocol`, so the host and the isolate share it; `ctx.bus.watch` behaves as before.
- 05e956c: `ctx.bus.watch(topic, onView, { keys? })` reads a topic's current value per key instead of its stream. It is experimental.
  
  - `onView(view, changed)` first gets a snapshot, the newest retained value of each key it watches, then the keys that changed. Values in between are skipped, so code that needs every record keeps `subscribe`.
  - Records with no key share the key `null`. A key leaves the view when retention removes its newest record.
  - Several watches on one topic share one watch on the bus, and each `onView` gets only its own keys. The next view waits until every `onView` on it has settled.
  - After a bus restart a watch carries on by itself. A memory topic the restart lost comes back as an empty view.
  - A large snapshot arrives in parts: every `view` message but the last has `more: true`, and `onView` runs once, after the last.
  - `createTestContext` gives `ctx.bus.watch`, and `watches()` lists the open ones.

### Patch Changes

- f96ad9b: The bus port gains the messages for watchers. These messages are experimental.
  
  - `watch` and `unwatch` go from an isolate to the bus, and `view` from the bus to an isolate. A watcher reads the current value per key instead of the stream.
  - `commits` gains an optional `seen`, the highest view settled per watch.
  - The types `WatchKey` and `ViewValue` are new.
  - `PROTOCOL` stays `{ v: 1, min: 1 }`, since the additions are new message types and an optional field.
  - `@isoloop/bus` and `@isoloop/runtime` build against the new message types.
- 165b28b: - The docs of `useWatch` and `ctx.bus.watch` now say to use `subscribe` to get every record. `useTopic` shows only the newest value, so it doesn't get every record either.
  - The docs of `useTopic` say that every record reaches the isolate, and point to `useWatch` for showing the current value per key.
- Updated dependencies [d452be7]
- Updated dependencies [abf56ab]
- Updated dependencies [659eefa]
- Updated dependencies [de19016]
- Updated dependencies [f96ad9b]
- Updated dependencies [05e956c]
  - @isoloop/protocol@0.2.0-next.0
  - @isoloop/dom@0.2.0-next.0

## 0.1.0

The first release of what an isolate runs on.

- **One way to write an isolate:** `defineIsolate` with a `start(ctx)`, for a widget, a feed, an engine or a request handler.
- **Plain DOM in a worker:** create elements, listen to input and style your surface, and the host draws it.
- **The bus:** typed publish and subscribe, straight to the bus worker, with replay after a restart.
- **The page when you need it:** async calls to measure, focus, scroll, navigate and get a canvas to draw on.
- **A lifecycle:** shutdown handlers, error reporting, and a hold against suspension.
- **Unit tests without a worker:** `createTestContext` from `@isoloop/runtime/testing`.
- **Experimental:** consumer groups and request and reply.

The changes made during the previews are in the `0.1.0-next.N` sections below.

## 0.1.0-next.12

### Patch Changes

- 3afc5f8: Each package's homepage on npm is its page on isoloop.dev, and each has search keywords. The public packages' npm descriptions say that they're Isoloop's and what each one does.
- 03d13ef: Each package has a README on npm: what it gives you, how to install it, a small example, and links to its guides and API reference.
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

### Patch Changes

- Updated dependencies [e5f3377]
- Updated dependencies [18972a8]
  - @isoloop/dom@0.1.0-next.9
  - @isoloop/protocol@0.1.0-next.9

## 0.1.0-next.8

### Patch Changes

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

### Patch Changes

- 0a22865: A pool's worker no longer closes itself when its last member says `bye`. It stays open until the host's loader terminates it after its last member. Before, the first `bye` after every member had left the routing table closed the worker. Members still shutting down lost their `bye`, so their stop waited out the full grace. A member the host had just sent `init` to never started, and from then on every start in that pool ended in a `ready-timeout`. In the File processor's fault runs on `0.1.0-next.5` (web `c4503e5`, a 4-core bench server at 2.0 GHz), it hit 3 of 15 balancer runs, as an image processor given up on in the first quarantine pool.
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

- 29f2296: New, `@experimental`: the `inspect` grant, which gives an isolate the inspection feed and its controls ([ADR 0020](https://github.com/isoloop/isoloop/blob/main/docs/adr/0020-inspection-feed.md), decision 6).
  
  - **`grants: { …, inspect: true }`** gives the isolate `ctx.inspector`; without it `ctx.inspector` is `undefined`. An isolate holding it can't be pooled: spawning one into a pool fails with `invalid_config`, because a pool merges its members' grants.
  - **`ctx.inspector`** mirrors the host's `Inspector`, asynchronously: `snapshot()`, `on(fn)`, `records(topic, { last })`, `tap({ topics, maxPerSec? }, fn)`, and the controls `restart(id)`, `kill(id)` and `block(id, ms)`. It runs on a port of its own to the host, never through the bus, so it keeps working while the bus restarts and doesn't appear in the bus figures. The feed reaches the port only while the isolate listens.
  - **The controls:** `restart` calls `kernel.restart`. `kill` ends the isolate's worker as a crash (`worker-error`), so the supervisor restarts it like any other. For a pooled isolate that's the pool's worker, so every member crashes and restarts. The call resolves once the kill is sent. `block` busy-loops the isolate's worker for up to 10 s, so you can watch the heartbeat go late and the supervisor act. After the host `Inspector`'s `close()`, or once `ctx.inspector`'s port has ended, the controls reject, while the last snapshot stays readable. Nothing gates them in production.
  - **The host's `Inspector`** gains the same `tap`, `records`, `restart`, `kill` and `block`.
  - **`heapBytes` is removed** from the beat and the feed's types. Nothing filled it: Chromium has `performance.memory` only on the main thread, not in workers. Memory per isolate comes from the host instead (ADR 0020, decision 4, amended).
  
  The new isolate message (`inspect { port }`) is an addition to the host–isolate seam ([ADR 0012](https://github.com/isoloop/isoloop/blob/main/docs/adr/0012-isolates-built-apart.md)), so under [ADR 0019](https://github.com/isoloop/isoloop/blob/main/docs/adr/0019-versioning-and-releases.md) it ships in a minor. Runtimes before it ignore the message.
- 12e43d0: `kernel.inspect()` now shows each isolate's memory, in Chromium on a cross-origin isolated page (ADR 0020, decision 4). The host measures with `performance.measureUserAgentSpecificMemory()` while a reader listens, at most every 5 s, and gives each isolate its worker's bytes as `memory: { bytes, at }`; a pool's members share their worker's figure (`shared: true`). The snapshot carries it and a new `memory` feed message sends it, to `ctx.inspector` too. Chromium answers at its next garbage collection, so a figure is coarse and can be many seconds old. Without cross-origin isolation, and in Firefox and Safari, there is no figure. `@isoloop/vite`'s existing `crossOriginIsolated: true` makes the dev and preview servers send the headers this needs. To tell workers apart, each one starts from `@isoloop/runtime/worker` with a fragment of its own. `virtual:isoloop/workers` now marks that entry's URL with `#isoloop-entry` for this, and the worker's `ready` reports that it started from it. Workers started from `@isoloop/runtime/bootstrap` directly keep one shared URL and get no memory figure. `@experimental`.
- c519268: A runtime message for the inspection feed's block control ([ADR 0020](https://github.com/isoloop/isoloop/blob/main/docs/adr/0020-inspection-feed.md), decision 4), `@experimental`. A host-to-isolate `block { ms }` busy-loops the isolate's worker for `ms`, cut to `MAX_BLOCK_MS` (10 s), so a developer can watch containment work: the beat goes late and the supervisor acts as it would for a stuck isolate. For a pool member it blocks the whole worker, and the time is billed to that member's `busyMs`. The host sends it only for inspect access; runtimes before this one ignore it.

### Patch Changes

- ce4dc9a: A consumer-group member that stops partway through a delivery now keeps the records it settled (ADR 0016, point 17). A commit entry carries `partial`, how many records of the next delivery are settled, in the order they arrived, and the broker covers those too. Before, a commit covered a delivery only once all its records were settled. So a member that crashed partway through a batch had its settled records sent again, and a record that crashed every member it reached, once settled, came back until the kernel gave up on all of them.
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

- 0e0ca1c: Runs inside each isolate's worker. `defineIsolate` for plain-DOM isolates; the bus client on `ctx.bus` (`publish`, `subscribe`, `request`); host calls for layout, focus and scrolling; heartbeats; `ctx.reportError` for an error that's the isolate's own; and opt-in suspension. `/bootstrap` and `/worker` are the entries the host loads.
  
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
