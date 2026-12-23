# @isoloop/bus

## 0.3.0-next.5

### Patch Changes

- Updated dependencies [dd0863a]
- Updated dependencies [a5f55fd]
- Updated dependencies [5a7d249]
- Updated dependencies [6850c30]
  - @isoloop/protocol@0.3.0-next.5
  - @isoloop/codec@0.3.0-next.5

## 0.3.0-next.4

### Patch Changes

- 8584986: When the bus fails to start, it now stops sending heartbeats, so the failed worker no longer looks alive to the host. When reading persistent topics back throws a `DOMException` and starting the bus in memory then fails as well, the bus now reports a fatal error without a `code`, so the host restarts it. Before, that failure became an unhandled rejection: the bus never sent `ready`, and the host waited for its ready timeout before restarting it.
- e41ea0c: The first reply the bus receives for a request now settles it, even when the topic's `reply` schema checks asynchronously. A later reply rejects with `already_replied` at once, and the first reply's check decides the answer: its value if it passes, `reply_invalid` to the requester if it fails. Before, with an async `reply` schema, the reply whose check finished first settled the request. A reply refused with `too_large` or `forbidden` still settles nothing. An async check that never finishes now holds the request: the requester gets `timeout`, and a later reply can't answer it.
- b14aa12: On a persistent topic, a request the bus delivered before a bus restart can be answered after it by a responder that reattached and hadn't committed the request, whether it or the requester reattaches first. Before, a responder that got the request again before the requester re-sent it had its reply refused, with `timeout` or `forbidden`, and the requester waited out its timeout. Now the new bus counts the responder as a recipient and keeps a reply that comes before the re-send, up to the default request timeout, then sends it to the requester when the re-send arrives.
- 5039d68: When a stored record breaks the restore of persistent topics, the bus now stops taking messages and closes the isolate connections it held while starting, as it does when the contracts fail. Before, it kept holding those connections and queueing what was sent to it until the host replaced the worker. The error it reports still has no `code`, so the host restarts the bus as before.
- 6bc938f: An isolate stopped and spawned again at once under the same id, before the bus has loaded its contracts, keeps its bus connection. The bus replayed the second `attach`'s port under the first one, closed it with the `detach` in between, and left the new instance on a closed port: its publishes and the records it watched never arrived, with no error. Each `attach` that waits for the contracts now takes its own port when it is replayed, and the replay keeps the order the messages arrived in.
- Updated dependencies [6262d3e]
  - @isoloop/protocol@0.3.0-next.4
  - @isoloop/codec@0.3.0-next.4

## 0.3.0-next.3

### Patch Changes

- @isoloop/codec@0.3.0-next.3
  - @isoloop/protocol@0.3.0-next.3

## 0.3.0-next.2

### Minor Changes

- b9f6908: The bus metrics' watched-topic rows (`TopicWatchMetrics`) gain an optional `snapshotKeys`: how many keys the snapshot map the bus keeps for the topic holds, present while it keeps one (`@experimental`). The devtools watcher table shows each topic's pool member watches beside its watches, and its kept snapshot map with the key count, in words ("kept, 4 keys" or "none kept"). The "showed 1 of every N records" ratio still comes from the `records` and `values` totals, in which a pool's worker counts as one watch.
- bbe01a6: A suspended isolate whose watch has `keys` now wakes only for records with one of those keys (`@experimental` watchers). Before, any record on a topic it watched woke it. A record without a key counts as the key `null`. An isolate that also subscribes to the topic, or watches it without `keys`, still wakes on any record. On a topic with such sleepers, each append does one key lookup however many isolates sleep there; other topics do no extra work.
- 022c1e3: The bus can serve a pool's watchers through one connection per pool (`@experimental` watchers). The host's `attach` message gains `pool` and `token` for a pool member, and `hub` for the pool's own watch connection. On that connection, `join` and `leave` messages say which member watches which topic, naming the member and its instance token, and the bus checks each member's subscribe grant at its `join`: a refused member gets `forbidden` while the others carry on. A `join` that arrives before its member's `attach` waits for it, and one from an instance already detached is refused with `not_found`. The bus ends the connection's watch of a topic when its last member leaves. A member that suspends sleeps on the keys it had joined, under its own id. The watcher figures in `bus:metrics` gain `members`, the number of member watches on a topic, while each pool connection counts as one watch.
- 7c74e8e: Waking a suspended isolate that watches a topic no longer reads the topic's whole retained log again (`@experimental` watchers). The bus keeps a topic's snapshot map past the 5 s grace while a suspended isolate, visual or headless, had a watch on it, and each snapshot now first brings the map up to date, from where it was last read to the tail. A woken watcher's snapshot costs the topic's keys plus the records published since, whatever the length of the log. A bus restart still starts with no map. The host's `detach` message gains `suspended`, sent when an isolate suspends.

### Patch Changes

- bcb34ba: Each pool worker now gets a bus connection of its own for its members' watches (`@experimental` watchers). The host opens it when the pool's worker starts, sends its port to the worker in a new `hub` message before the first member's `init`, and detaches it when the worker ends; after a bus restart the worker gets a new port in a `hub` message with `reattach`. Own workers get none. Each start of a pool member is a new instance with a token of its own: the host sends it in the member's `attach` with the pool's name and in its `init` (new `token` field), and keeps it when the member is reattached after a bus restart. In `bus:metrics`, the row of `ports` for a pool's connection carries `hub` with the pool's name.
- Updated dependencies [b9f6908]
- Updated dependencies [91d2b9a]
- Updated dependencies [0258a50]
- Updated dependencies [cfda389]
- Updated dependencies [022c1e3]
- Updated dependencies [bcb34ba]
- Updated dependencies [7c74e8e]
- Updated dependencies [6c985e0]
  - @isoloop/protocol@0.3.0-next.2
  - @isoloop/codec@0.3.0-next.2

## 0.3.0-next.1

### Minor Changes

- 1dd1d0a: The bus groups records into fewer deliveries while a stream is busy. A subscription that got nothing in the last millisecond gets a new record at once, as before. Once it has been sent something, records that arrive within the window wait for the window's end, or until 64 are ready, and reach its handler together in one delivery. A lone record, such as one published by a click, isn't delayed. On a stream that stays busy, browsers stretch the window to about 4 ms, because they raise a timer set from inside another timer to at least 4 ms after a few rounds.
  
  Records still reach each handler one at a time, in order, with the same offsets; what changes is that several can arrive in the same task. Code that expects one handler call per `publish`, or reads a record straight after its `publish` settles, may see it a few milliseconds later than before.
  
  `KernelConfig.bus.delivery` (`@experimental`) sets the window and the cap: `{ windowMs, max }`, defaults 1 ms and 64. `windowMs: 0` delivers every record as soon as it's appended, as before. `@isoloop/host` and `@isoloop/protocol` export its `DeliveryConfig` type.
- 7b5d631: The bus counts its deliveries. Each row of `BusMetrics.subscriptions` (and so the inspection feed's `metrics` message) has `deliveriesPerSec` and `recordsPerDelivery`, averaged over the last sample (a consumer group has one row for all its members), and `BusMetrics.ports` counts `deliver`, `publish`, `publishes`, `result` and `results` messages a second on each isolate's port. All of these are `@experimental`. `InspectBus.delivery` carries `{ windowMs, max }` when `KernelConfig.bus.delivery` was set, and is absent otherwise. When it is present, the devtools Bus tab shows "Delivery: window N ms, cap M (set in KernelConfig)" and two columns on the Subscriptions rows, deliveries a second and records per delivery; without it the tab looks as before.
- 55ee397: Publishes made together reach the bus as one message; each still settles on its own. The publishes an isolate makes in one microtask, such as a loop of `ctx.bus.publish` calls, go out as one message, and the bus answers the ones it settles together in one reply. A lone publish goes out as before. Each record is still checked, appended and answered on its own and in order, so a record that fails its schema rejects only its own `publish`. While contracts load, each record counts against the 1,000-call buffer as if it were sent alone.

### Patch Changes

- Updated dependencies [1dd1d0a]
- Updated dependencies [7b5d631]
- Updated dependencies [55ee397]
  - @isoloop/protocol@0.3.0-next.1
  - @isoloop/codec@0.3.0-next.1

## 0.3.0-next.0

### Patch Changes

- Updated dependencies
  - @isoloop/protocol@0.3.0-next.0
  - @isoloop/codec@0.3.0-next.0

## 0.2.0

### Minor Changes

- 2fb0e40: The bus worker serves watches: the current value per key of a topic, instead of every record. Watches are experimental.
  
  - A watch first gets a snapshot, the newest retained value of each key it asks for. After that it gets only the keys that changed, with their newest value, and the next view goes out once the last one is seen.
  - A key leaves the view when retention removes its newest record. On a compacted topic, keys stay.
  - A watch needs the subscribe grant for its topic.
  - With `dev: true`, the bus warns once when a watch of every key holds more than 1,000 keys.
- de19016: The bus metrics and the devtools panel show watched topics. These figures are experimental.
  
  - Each topic row in `BusMetrics` gains `watch` once the topic has had a watch: the watches on it now, the distinct keys they hold, the transport (`'messages'`), and the records appended while each watch was on the topic and the values sent to watches, since the bus worker started. The host's watches are counted with the isolates'.
  - The devtools bus view lists watched topics under the topics table, with how many of the topic's records each watch showed, in words, such as "showed 1 of every 40 records on the topic".
- 05e956c: `ctx.bus.watch(topic, onView, { keys? })` reads a topic's current value per key instead of its stream. It is experimental.
  
  - `onView(view, changed)` first gets a snapshot, the newest retained value of each key it watches, then the keys that changed. Values in between are skipped, so code that needs every record keeps `subscribe`.
  - Records with no key share the key `null`. A key leaves the view when retention removes its newest record.
  - Several watches on one topic share one watch on the bus, and each `onView` gets only its own keys. The next view waits until every `onView` on it has settled.
  - After a bus restart a watch carries on by itself. A memory topic the restart lost comes back as an empty view.
  - A large snapshot arrives in parts: every `view` message but the last has `more: true`, and `onView` runs once, after the last.
  - `createTestContext` gives `ctx.bus.watch`, and `watches()` lists the open ones.

### Patch Changes

- 8fedffd: With the kernel's `dev: true`, the bus now warns in the console, once per topic per isolate, when an isolate subscribes to a topic it already subscribes to. The newer subscription replaces the older one, as before; the warning names the isolate and the topic, since a second `bus.subscribe` on the same topic is the usual cause.
- 78ebf7f: Several components can now `useTopic` the same topic, and they all update. Every `useTopic` on a topic in one isolate shares one bus subscription: the first to mount subscribes, the last to unmount unsubscribes, and a component that mounts later gets the current value at once. Before, a second `useTopic` on a topic replaced the first, which stopped updating. The first `useTopic`'s `from` sets where the shared subscription starts; a later one with a different `from` gets the shared value, and the console warns once. `useRoute` shares the route topic's subscription the same way. The bus's dev warning for a repeated subscribe names `bus.subscribe`, since `useTopic` no longer causes it.
- f96ad9b: The bus port gains the messages for watchers. These messages are experimental.
  
  - `watch` and `unwatch` go from an isolate to the bus, and `view` from the bus to an isolate. A watcher reads the current value per key instead of the stream.
  - `commits` gains an optional `seen`, the highest view settled per watch.
  - The types `WatchKey` and `ViewValue` are new.
  - `PROTOCOL` stays `{ v: 1, min: 1 }`, since the additions are new message types and an optional field.
  - `@isoloop/bus` and `@isoloop/runtime` build against the new message types.
- Updated dependencies [d452be7]
- Updated dependencies [659eefa]
- Updated dependencies [de19016]
- Updated dependencies [f96ad9b]
- Updated dependencies [05e956c]
  - @isoloop/protocol@0.2.0
  - @isoloop/codec@0.2.0

## 0.2.0-next.2

### Patch Changes

- @isoloop/codec@0.2.0-next.2
  - @isoloop/protocol@0.2.0-next.2

## 0.2.0-next.1

### Patch Changes

- @isoloop/codec@0.2.0-next.1
  - @isoloop/protocol@0.2.0-next.1

## 0.2.0-next.0

### Minor Changes

- 2fb0e40: The bus worker serves watches: the current value per key of a topic, instead of every record. Watches are experimental.
  
  - A watch first gets a snapshot, the newest retained value of each key it asks for. After that it gets only the keys that changed, with their newest value, and the next view goes out once the last one is seen.
  - A key leaves the view when retention removes its newest record. On a compacted topic, keys stay.
  - A watch needs the subscribe grant for its topic.
  - With `dev: true`, the bus warns once when a watch of every key holds more than 1,000 keys.
- de19016: The bus metrics and the devtools panel show watched topics. These figures are experimental.
  
  - Each topic row in `BusMetrics` gains `watch` once the topic has had a watch: the watches on it now, the distinct keys they hold, the transport (`'messages'`), and the records appended while each watch was on the topic and the values sent to watches, since the bus worker started. The host's watches are counted with the isolates'.
  - The devtools bus view lists watched topics under the topics table, with how many of the topic's records each watch showed, in words, such as "showed 1 of every 40 records on the topic".
- 05e956c: `ctx.bus.watch(topic, onView, { keys? })` reads a topic's current value per key instead of its stream. It is experimental.
  
  - `onView(view, changed)` first gets a snapshot, the newest retained value of each key it watches, then the keys that changed. Values in between are skipped, so code that needs every record keeps `subscribe`.
  - Records with no key share the key `null`. A key leaves the view when retention removes its newest record.
  - Several watches on one topic share one watch on the bus, and each `onView` gets only its own keys. The next view waits until every `onView` on it has settled.
  - After a bus restart a watch carries on by itself. A memory topic the restart lost comes back as an empty view.
  - A large snapshot arrives in parts: every `view` message but the last has `more: true`, and `onView` runs once, after the last.
  - `createTestContext` gives `ctx.bus.watch`, and `watches()` lists the open ones.

### Patch Changes

- 8fedffd: With the kernel's `dev: true`, the bus now warns in the console, once per topic per isolate, when an isolate subscribes to a topic it already subscribes to. The newer subscription replaces the older one, as before; the warning names the isolate and the topic, since a second `bus.subscribe` on the same topic is the usual cause.
- 78ebf7f: Several components can now `useTopic` the same topic, and they all update. Every `useTopic` on a topic in one isolate shares one bus subscription: the first to mount subscribes, the last to unmount unsubscribes, and a component that mounts later gets the current value at once. Before, a second `useTopic` on a topic replaced the first, which stopped updating. The first `useTopic`'s `from` sets where the shared subscription starts; a later one with a different `from` gets the shared value, and the console warns once. `useRoute` shares the route topic's subscription the same way. The bus's dev warning for a repeated subscribe names `bus.subscribe`, since `useTopic` no longer causes it.
- f96ad9b: The bus port gains the messages for watchers. These messages are experimental.
  
  - `watch` and `unwatch` go from an isolate to the bus, and `view` from the bus to an isolate. A watcher reads the current value per key instead of the stream.
  - `commits` gains an optional `seen`, the highest view settled per watch.
  - The types `WatchKey` and `ViewValue` are new.
  - `PROTOCOL` stays `{ v: 1, min: 1 }`, since the additions are new message types and an optional field.
  - `@isoloop/bus` and `@isoloop/runtime` build against the new message types.
- Updated dependencies [d452be7]
- Updated dependencies [659eefa]
- Updated dependencies [de19016]
- Updated dependencies [f96ad9b]
- Updated dependencies [05e956c]
  - @isoloop/protocol@0.2.0-next.0
  - @isoloop/codec@0.2.0-next.0

## 0.1.0

The first release of the bus.

- **Contracts:** topics with schemas from any Standard Schema library, typed where you use them and checked on every publish.
- **Retention:** keep the newest records, a span of time, or the latest record for each key.
- **Replay:** a subscriber that starts late, or restarts, reads what it needs from the log.
- **Backpressure:** records wait in the log for a busy subscriber, within the topic's retention.
- **History that lasts:** a persistent topic's records and committed positions survive a reload and a restart of the bus.
- **Contract tests:** `testContracts` from `@isoloop/bus/testing` checks your schemas against samples.
- **Experimental:** consumer groups, request and reply, and a topic described as a tool for agents.

The changes made during the previews are in the `0.1.0-next.N` sections below.

## 0.1.0-next.12

### Patch Changes

- 3afc5f8: Each package's homepage on npm is its page on isoloop.dev, and each has search keywords. The public packages' npm descriptions say that they're Isoloop's and what each one does.
- 03d13ef: Each package has a README on npm: what it gives you, how to install it, a small example, and links to its guides and API reference.
- Updated dependencies [2788228]
- Updated dependencies [3afc5f8]
  - @isoloop/protocol@0.1.0-next.12
  - @isoloop/codec@0.1.0-next.12

## 0.1.0-next.11

### Patch Changes

- 4e670e2: `@isoloop/bus` no longer exports the names its entry carried for the bus worker's own use, all marked `@internal`: `Broker`, `TsEngine`, `MemoryStorage`, the engine and broker types (`LogEngine`, `LogStorage`, `BusPort`, `BrokerOptions` and the rest), and the helpers `publishId`, `estimateSize`, `effectiveDurability`, `toIssues`, `topicConfig` and `isUnchecked`. The public API is unchanged.
- f973a86: `@isoloop/bus` and `@isoloop/devtools` name their scripts in `sideEffects`: the bus worker (`./dist/bus-worker.js`) and the devtools panel (`./dist/panel.js`) run code when they load, so a bundler that meets one in an `import` keeps it rather than dropping it. Their other files stay side-effect-free.
- @isoloop/codec@0.1.0-next.11
  - @isoloop/protocol@0.1.0-next.11

## 0.1.0-next.10

### Patch Changes

- e9b3d2b: The bus's TSDoc is complete for the API reference: `topic` and `contracts` have examples, parameters and return values; `contracts` lists the `ContractsError` codes it throws; every field of a topic's definition and of `Retention` says what it does and its default; `testContracts` and `ContractProblem` are documented. The comments no longer cite design records.
- Updated dependencies [b303cb3]
- Updated dependencies [799ca7e]
  - @isoloop/protocol@0.1.0-next.10
  - @isoloop/codec@0.1.0-next.10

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
  - @isoloop/protocol@0.1.0-next.9
  - @isoloop/codec@0.1.0-next.9

## 0.1.0-next.8

### Patch Changes

- @isoloop/codec@0.1.0-next.8
  - @isoloop/protocol@0.1.0-next.8

## 0.1.0-next.7

### Minor Changes

- 3c354e8: A request that the topic's retention removes before the bus delivers it to any subscriber now fails at once with the new error code `dropped`, with the message "the request was dropped: the topic's retention was full; retry or raise retention" (ADR 0018, decision 5). Before, its caller waited out the whole timeout. It applies to `kernel.request` and to an isolate's own `bus.request`; a request already delivered stays its responder's to answer, and retention keeps its meaning. On a topic keeping 100 records, a burst of 1,000 calls at once now gets 100 answers and 900 `dropped`. The dev MCP reports it as a tool error, `dropped: <message>`, and `@isoloop/webmcp` rejects with the `BusError`. Size a tool's topic's retention for its largest burst of calls.

### Patch Changes

- Updated dependencies [3c354e8]
  - @isoloop/protocol@0.1.0-next.7
  - @isoloop/codec@0.1.0-next.7

## 0.1.0-next.6

### Patch Changes

- Updated dependencies [8e04ddf]
  - @isoloop/protocol@0.1.0-next.6
  - @isoloop/codec@0.1.0-next.6

## 0.1.0-next.5

### Patch Changes

- @isoloop/codec@0.1.0-next.5
  - @isoloop/protocol@0.1.0-next.5

## 0.1.0-next.4

### Patch Changes

- @isoloop/codec@0.1.0-next.4
  - @isoloop/protocol@0.1.0-next.4

## 0.1.0-next.3

### Minor Changes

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

### Patch Changes

- 01a658a: Internal: the bus can make JSON Schema (draft 2020-12) from a topic's schemas through the vendored Standard JSON Schema interface (`~standard.jsonSchema`, Zod ≥ 4.2). A schema without the interface, an `unchecked()` schema, or a converter that throws comes back as a typed "not exportable" result. The kernel's agent tools and `isoloop contracts export` use it (ADR 0018, ADR 0003 decision 21).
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
  - @isoloop/codec@0.1.0-next.3

## 0.1.0-next.2

### Patch Changes

- @isoloop/codec@0.1.0-next.2
  - @isoloop/protocol@0.1.0-next.2

## 0.1.0-next.1

### Patch Changes

- @isoloop/codec@0.1.0-next.1
  - @isoloop/protocol@0.1.0-next.1

## 0.1.0-next.0

### Minor Changes

- 0e0ca1c: The log bus, run in its own worker (`@isoloop/bus/worker`). Topics are declared with `topic()` and a Standard Schema, validated in the broker, and gathered in one contracts module. Each subscriber has its own offset and a start position (`latest`, `earliest` or `committed`); commits go out together per port ([ADR 0016](https://github.com/isoloop/isoloop/blob/main/docs/adr/0016-fewer-messages-per-record.md)). Topics have retention, request and response, and an optional durable history in OPFS. A new topic version can be seeded from an older one, and isolates reattach after a bus restart ([ADR 0003](https://github.com/isoloop/isoloop/blob/main/docs/adr/0003-schema-format-standard-schema.md), [ADR 0007](https://github.com/isoloop/isoloop/blob/main/docs/adr/0007-bus-worker-supervision.md)). `@isoloop/bus/testing` has helpers for tests.
  
  This entry replaces the interim notes written during development with the package as it stands before its first versioned prerelease.
  
  The working notes written before this release are kept as history in [`docs/history/interim-changesets.md`](https://github.com/isoloop/isoloop/blob/main/docs/history/interim-changesets.md).
- f37983d: A consumer group no longer loses a record redelivered to a member (#211; ADR 0016, points 10–14). When a member left, its uncommitted records went to the others, and a member's next commit could cover one of them before its handler ran; if that member then stopped (a balancer move, say), nobody got the record again. Every `deliver` now carries a `seq`, counting deliveries to the subscription on its connection from 1, and every `commits` entry carries the highest `seq` settled whole with every delivery before it. A group commit covers only records with `offset ≤ offset` and `seq ≤ seq`, so a record redelivered after the deliveries it settled stays uncovered. Own subscriptions keep the offset rule, and host subscriptions send the same `seq`. `createCommitter`'s `settle` now takes `{ offset, seq }`, and `deliveryPoints` gives each record of a delivery its point.
  
  A consumer group that has a committed offset now resumes after it whatever `from` says: an emptied group rejoining with `from: 'earliest'` no longer replays the topic. `from` applies only before the group's first commit, or after its offsets were dropped with the topic, and a member joining a group that has members takes records from where the group is. Group members don't need `from: 'committed'` to keep their place.
  
  `ctx.bus.commit(record)` settles that record and every one delivered before it on its subscription, and a record delivered before a bus restart no longer commits on the new port.

### Patch Changes

- Updated dependencies [0e0ca1c]
- Updated dependencies [0e0ca1c]
- Updated dependencies [f37983d]
  - @isoloop/codec@0.1.0-next.0
  - @isoloop/protocol@0.1.0-next.0
