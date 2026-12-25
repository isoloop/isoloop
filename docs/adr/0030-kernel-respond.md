# ADR 0030: `kernel.respond`, the host answers requestable topics

- **Status:** Accepted (2026-12-09), after the planning review of M9 Large-file editor's library rows (Q52, Q66 to Q81, Q85, Q87, Q88, Q92 and Q94, yes to all).
- **Date:** 2026-12-09
- **Amended:** 2026-12-10, a handler that fails after its `signal` aborted isn't logged (see [the amendment](#amended-a-failure-after-the-signal-aborted-isnt-logged-2026-12-10)); 2026-12-23, the host holds its own requests on a topic until the bus answers its responder's subscribe (see [decision 10](#10-reading-from-latest-and-the-gap-before-the-first-commit), #678); 2026-12-24, it also holds requests queued while no bus worker is up and requests re-sent after the bus died (decision 10, #770). Corrected 2026-12-23: decision 5 and one consequence named two rules where one applies. Corrected 2026-12-24: decisions 5 and 8 said that binding the responder first gets a queued or re-sent request to it (see decision 10). Clarified 2026-12-25: on a topic that is still seeding, the responder gets the requests that waited for the seed (decision 10, #767).
- **Amends:** [ADR 0018](0018-tools-for-agents.md#6-no_responder-at-once), decision 6: a host responder counts for `no_responder` (decision 5 here).
- **Takes over:** [ADR 0022](0022-tauri.md#2-kernelrespond-the-host-answers-requestable-topics), decision 2, and answers its question 2: `kernel.respond` ships in `0.3.0`, ahead of M12 Tauri, which builds `exposeCommands` on it.
- **Plan:** [M9 Large-file editor](../plans/m9-large-file-editor.md), decision 70, row L6. Ships in `0.3.0` as `@experimental` ([releases](../plans/roadmap.md#releases)).
- **Touches:** [ADR 0005](0005-bus-topology-message-channels.md) (records reach the main thread only for host consumers the app asked for), [ADR 0007](0007-bus-worker-supervision.md) (reattach after a bus restart), [ADR 0016](0016-fewer-messages-per-record.md) (commits), [ADR 0018](0018-tools-for-agents.md) (decision 7, idempotent handlers; the rejected host-side tool handler), [ADR 0019](0019-versioning-and-releases.md) (an addition outside the isolate seam).

## Context

A requestable topic is a topic with a `reply` schema. A caller appends a request record, every subscriber gets it, and a subscriber answers with a reply that the bus checks against the `reply` schema. Isolates do both sides: `bus.request` and `bus.reply`. The host only asks: `kernel.request` ([ADR 0018](0018-tools-for-agents.md), decision 4). Nothing on the host can answer.

Some answers can only come from the main thread: a Window-only API, a Tauri command (`invoke` needs `window`), or an engine that an app runs on the main thread. M9 Large-file editor's `?engine=main` build is the last kind. Its engine has to answer `results.page` requests, and the shell's README says it can't today. [ADR 0022](0022-tauri.md) sketched `kernel.respond` for M12 Tauri in `0.4.0`. The editor needs it in `0.3.0`.

What the code does today:

- **`kernel.request`** (`packages/host/src/kernel/kernel.ts`) refuses a call before sending anything, in this order: `forbidden` for `isoloop.*` topics, `bus_unavailable` without contracts, `unknown_topic`, `not_requestable` for a topic with no `reply` schema. Then it fails at once with `no_responder` when no isolate could answer: none has a subscribe grant for the topic, or every one that has is `failed` or stopped. It counts only isolates.
- **The broker** (`packages/bus/src/broker/broker.ts`) counts every connection it delivers a request to as one of the request's recipients, and takes a `reply` from any recipient. It checks nothing else about the sender. The first reply it receives settles the request. A valid reply is the answer. A reply that fails the `reply` schema answers the caller with `reply_invalid`. Later replies get `already_replied`. A caller's timeout stays in the broker, which forgets the request when it runs out without telling any recipient. A request record's `req` is `{ from, id, via }`.
- **`kernel.subscribe`** (`packages/host/src/bus/controller.ts`) opens a bus connection of its own, with a port that only listens for deliveries. It calls its handler for each record without waiting for it, then settles the whole delivery at once. A handler that throws is logged. Its `off()` closes the port at once and detaches the connection with its offsets dropped.
- **An isolate's subscription** runs one record at a time and waits for an async handler before the next. A handler that throws is reported and sends no reply.
- **Credit.** Each subscription starts with 1,000 records of credit. A commit gives back the credit of every delivered record at or below its offset, so a commit is a prefix.
- **After a bus restart** the controller sends its queued calls first, the host's re-sent requests among them, then binds connections again in the order they were first made. A memory topic's offsets start again from 0. A reattached subscription to a persistent topic resumes from its commit if it made one on the old bus, and from its `from` otherwise.

The forces:

- **The isolate seam only grows** ([ADR 0012](0012-isolates-built-apart.md)). Respond has to work with isolates as they are: they call `bus.request` and see no difference.
- **No record crosses the main thread** except for host consumers the app asked for ([ADR 0005](0005-bus-topology-message-channels.md)).
- **ADR 0018 rejected a host-side tool handler,** because it would run agent calls on the main thread.
- **Delivery is at least once.** Handlers are idempotent by `req.id` ([ADR 0018](0018-tools-for-agents.md), decision 7).
- **New public API starts `@experimental`.**

## Decision

### 1. The call and its handler

```ts
const off = kernel.respond(pageTopic, async (value, { id, from, via, key, signal }) => {
  return engine.page(value.offset, value.count, { signal });
});
```

- **`kernel.respond(topic, handler)` returns `off()`.** It's public, `@experimental` and additive: a new method on the kernel, outside the isolate seam. Isolates call `bus.request` as today, and respond adds no grant.
- **The handler gets the request's value first,** checked by the bus against the topic's schema. Its second argument holds `id`, `from` and `via` from the record's `req`, the record's `key`, and an abort `signal` (decision 9). `from` is the caller's isolate id, or `'host'`.
- **What the handler returns, or what its promise resolves with, is the reply.** The bus checks it against the topic's `reply` schema, as it checks an isolate's.

ADR 0022's sketch was `(req, { signal })`. This keeps its shape and adds what ADR 0018 asks a handler to see: `id`, to be idempotent (decision 7 there), and `via`, to refuse or log agent calls (decision 4 there).

Rules: `bus.kernel-respond`, `bus.respond-handler`

### 2. Checks at the call

`respond` throws a `BusError` at once, and registers nothing, for a topic it can't answer. It checks in `kernel.request`'s order and with its codes:

1. `forbidden` for an `isoloop.*` topic;
2. `bus_unavailable` without contracts;
3. `unknown_topic` for a topic not in the contracts;
4. `not_requestable` for a topic with no `reply` schema.

Then it throws `invalid`:

- **when the topic already has a host responder** on this kernel: "`<topic>` already has a host responder". One host responder per topic. To replace it, call its `off()` first;
- **when the topic is exposed to agents** (it's in `kernel.tools()`): "`<topic>` is exposed to agents; answer it from an isolate". ADR 0018's rejection of a host-side tool handler holds as written. A topic exposed to agents never has a host responder, so at most one of the two applies.

Rules: `bus.respond-topic-checks`, `bus.respond-one-per-topic`, `bus.respond-refuses-agent-tools`

### 3. The reply goes out on the responder's own connection

- **Each `respond` is its own bus connection,** as each `kernel.subscribe` is. It subscribes to its topic, and answers each request on the same port with the existing `reply` message, then reads the `result` that comes back. The broker already takes a reply from any connection it delivered the request to, so neither the protocol nor the broker changes. The "new host-to-bus reply message" first planned for respond isn't needed.
- **A reply appends no record,** so the connection still publishes to none.
- **Records of the topics the host responds to cross the main thread, and only those.** That's a host consumer the app asked for, as `kernel.subscribe` is (ADR 0005).

Rules: `bus.respond-own-connection`, `bus.respond-crosses-main-thread`

### 4. Requests take the bus's usual path

- **The host's own request to its own responder goes through the bus.** The record is appended with `req: { from: 'host', id, via }`, delivered to the responder's connection and answered there, so the schemas are checked, the record is in the log for inspection and taps, and timeouts and `via` work as for any request. It costs two trips to the bus worker per call.
- **With several responders on a topic,** a host responder and isolates, every responder's handler runs on every request. The first reply the bus receives settles it, as for any request today: a valid one is the answer, and one that fails the `reply` schema answers the caller with `reply_invalid`. Later replies get `already_replied`. One responder per topic is the usual case, and the guide says what happens with several.
- **A handler that throws or rejects** is logged with `console.error` and sends nothing. One that fails after its `signal` aborted isn't logged (see [the amendment](#amended-a-failure-after-the-signal-aborted-isnt-logged-2026-12-10)). The caller times out, after 30 s by default for `kernel.request`. That's what an isolate's failing handler does today. A handler that can fail returns the failure as a value the `reply` schema allows, such as `{ ok: false, reason }`, and the guide shows it.

Rules: `bus.respond-host-request-through-bus`, `bus.respond-every-handler-runs`, `bus.respond-handler-throws`

Rules: (bears on) `con.who-replies`

### 5. A host responder counts for `no_responder`

This amends [ADR 0018](0018-tools-for-agents.md#6-no_responder-at-once), decision 6. Before sending a `kernel.request`, the host counts a host responder on the topic as one that could answer, from its `respond` call until its `off()`, whatever the bus is doing. While the bus starts or restarts, the host's requests are queued and re-sent, and the responder is bound again first (decision 8), so a request made then is answered. *(Corrected 2026-12-24: being bound first didn't make sure of that. Since #770 the host holds such a request until the new bus answers the responder's subscribe, see [decision 10](#10-reading-from-latest-and-the-gap-before-the-first-commit).)* An isolate's own `bus.request` still gets no such check.

The released rule that states ADR 0018's check, `agent.no-responder`, keeps its wording until L6's code PR changes the code. That PR amends it, with the `kernel.request` TSDoc, its error message, the `no_responder` comment in `@isoloop/protocol` and the guides. Until then the rule below says what changes, and `agent.no-responder` links to it. `bus.host-subscriptions` is about `kernel.subscribe` connections, says nothing about the check, and keeps its wording. *(Corrected 2026-12-23: this paragraph first named `bus.host-subscriptions` as a second rule stating the check. It never did, and #678 amended only `agent.no-responder`.)* *(Built in 0.3, #678: `agent.no-responder` now counts a host responder.)*

Rules: `bus.host-responder-counts`

Rules: (bears on) `agent.no-responder`

### 6. Handlers run at once

- **Each request's handler starts when its record arrives,** so several run at once and replies go out in any order. A slow request doesn't hold up the ones behind it. This differs from both neighbours on purpose: `kernel.subscribe` commits a delivery before its handlers finish, and an isolate's subscription runs one record at a time.
- **The respond connection commits every request before the oldest one still running,** and never that one, in ADR 0016's `commits`. A commit is a prefix and a subscription's credit is 1,000 records, so at most 1,000 requests from one bus are delivered to a responder and not yet settled, and at most 1,000 of its handlers run at once.
- **A handler that never settles holds the commit.** About 1,000 later requests are still delivered and answered. Then the responder gets nothing more until that handler settles, and those callers time out. A handler must settle (decision 7).
- **A handler that checks `id` treats a run still in progress as taken.** A request re-sent after a bus restart can arrive while its first run, already aborted (decision 9), hasn't stopped.

Rules: `bus.respond-concurrent`, `bus.respond-commit-before-running`, `bus.respond-hung-handler`

### 7. Stopping a responder

- **`off()` stops new requests at once:** it unsubscribes the topic. Handlers already running still send their replies, so their callers get the answer they were already owed. The connection detaches when the last one settles.
- **The topic is free for a new `respond` as soon as `off()` returns** (decision 2).
- **After `off()` the connection sends no commits:** the broker refuses a commit for a topic the connection no longer subscribes to. It detaches with its offsets dropped, as a `kernel.subscribe` connection does.
- **There's no drain timer.** A handler that never settles keeps its connection until it settles, until `kernel.destroy()`, or until the bus that delivered its request dies. While it waits, that's one idle connection with no subscription. A responder already stopped isn't bound again on a new bus.
- **`off()` doesn't abort `signal`** (decision 9). The TSDoc and the guide say every handler must settle and should watch `signal`.

Rules: `bus.respond-off`, `bus.respond-off-frees-topic`, `bus.respond-off-drops-offsets`, `bus.respond-off-no-timer`

### 8. Bus restarts

- **A responder comes back with no app code.** On a new bus, respond connections are bound first: before the controller sends its queue, re-sent requests included, and before any other connection is bound again. `kernel.subscribe` connections keep their order. A request re-sent by the host or by an isolate then reaches the responder, although it reads from `latest` (decision 10). *(Corrected 2026-12-24: being bound first doesn't put the responder's subscribe ahead of a re-sent request. The host now holds its own until the new bus answers that subscribe. An isolate's isn't held and can still arrive first. See [decision 10](#10-reading-from-latest-and-the-gap-before-the-first-commit), #770.)*
- **A reply to a request the old bus delivered is dropped by the host,** never sent to the new bus. The broker matches a reply by topic, offset and recipient only, and a memory topic's offsets start again from 0, so an old offset can name a different request on the new bus.
- **A handler may run twice for one request:** once for the delivery from the old bus, once for the re-sent request. Handlers are idempotent by `id`, as ADR 0018 decision 7 asks of every handler.
- **L6's tests cover** a bus crash with a request in flight for a host caller and for an isolate caller, a responder registered after the calling isolate was spawned, and a persistent requestable topic.

Rules: `bus.respond-bound-first`, `bus.respond-old-replies-dropped`, `bus.respond-idempotent`

### 9. The handler's signal

The handler's `signal` aborts when its reply can no longer be delivered, and on nothing else:

- on `kernel.destroy()`;
- when the bus that delivered the request dies (its reply is dropped, decision 8).

It doesn't abort on `off()`, whose running handlers still reply (decision 7). It doesn't abort when the caller times out or aborts either: the delivery doesn't carry the caller's timeout, and the broker forgets a request at its timeout without telling any recipient.

Rules: `bus.respond-signal`

### 10. Reading from `latest`, and the gap before the first commit

- **The responder subscribes from `latest`,** `kernel.subscribe`'s default. A request appended before the responder's subscription is in place isn't delivered to it, and its caller times out. An isolate's `bus.request` has no `no_responder` check, so it can be in that position. The guide says to call `respond` right after `createKernel`, before spawning isolates that request.
- **The gap before the first commit is an accepted limit.** On a persistent requestable topic, a reattached subscription resumes from its commit only if it committed on the old bus, and from `latest` otherwise. If the bus dies before the respond connection's first commit reaches it, the requests already in the log aren't delivered to it again on the new bus. Their callers re-send them, but a persistent topic doesn't append a re-sent request again, so the responder never gets it and the caller times out. The window runs from `respond` until its first commit is handled, which is at most one commit interval after its first request settles. Closing it belongs in the broker, not in respond. (isoloop#663 is a different fault on the same path: an answer refused after a redelivery.)

*Amended (2026-12-23):* a `kernel.request` made right after `respond` could reach the bus before the responder's subscribe, which travels on another port, and a responder reading from `latest` would never get it. So while the bus runs, the host holds its own requests on that topic until the bus answers the responder's subscribe, which on a seeding topic is when the seed ends. It then sends them, whether the subscribe succeeded or failed, and `off()` sends them too. A failed subscribe is logged with `console.error`. Nothing else is held: not requests on other topics, publishes, or isolates' requests. A held request's timeout runs from its `kernel.request` call, so the time it's held counts against it. If the bus dies, held requests are re-sent like any others (decision 8).

*Amended (2026-12-24):* on such a topic the host also holds its own requests that were queued while no bus worker was up, and those it re-sends after the bus died (#770). It used to send both as soon as the new worker existed. Binding the responder first (decision 8) didn't put its subscribe ahead of them, because the subscribe travels on the responder's own port. When the new bus handled the request before the subscribe, a responder reading from `latest` never got it and the caller timed out, although decisions 5 and 8 said it would be answered. Now each of these requests waits until the new bus answers the responder's subscribe. On one topic they go out in the order they were made, and the paragraph above applies to them too: a failed subscribe and `off()` send them, their timeout runs from the call, and if that bus dies as well, they wait for the next one. Publishes and requests on other topics aren't held, so one made after a held request can reach the bus before it. An isolate's re-sent request still isn't held, and binding the responder first doesn't guarantee that it arrives after the subscribe.

*Clarified (2026-12-25):* on a topic that is still seeding, the first bullet doesn't hold for a request that waited for the seed. When the responder's subscribe reaches the bus before the seed ends, the responder gets every request that waited, including one sent before it subscribed ([ADR 0003](0003-schema-format-standard-schema.md#versioning-and-seeding), decision 18, #767). That includes an isolate's request re-sent after the bus died, when the new bus is still seeding. If the seed ends before the subscribe arrives, the first bullet applies as on any topic.

Rules: `bus.respond-from-latest`, `bus.respond-first-commit-gap`, `bus.respond-host-requests-wait`

### Amended: a failure after the signal aborted isn't logged (2026-12-10)

A handler that throws or rejects once its `signal` has aborted isn't logged. The signal aborts only when the reply can no longer be delivered (decision 9), so the host already drops what the handler returns, and it drops the failure the same way. A handler that passes `signal` to its work rejects on every `kernel.destroy()` and on every bus death, and logging each of those reported nothing the app can act on. The check is the signal, not the error's name: work that was aborted can fail with any error. A failure while the signal is live is logged as before, an `AbortError` from the handler's own controller included.

Rules: `bus.respond-handler-throws`

## Consequences

- **The host can answer requestable topics:** M9 Large-file editor's `?engine=main` answers `results.page` with it, and M12 Tauri's `exposeCommands` and Window-only APIs can build on it.
- **All additions, all `@experimental`:** one kernel method, no protocol message, no new error code, no grant. L6 touches `packages/host` and a doc comment in `packages/protocol`.
- **Each responder is one more bus connection,** and the records of its topic cross the main thread.
- **A failing host handler costs its caller the whole timeout,** as a failing isolate handler does. Apps that want a fast failure put it in their `reply` schema.
- **One hung handler stops its responder** after about 1,000 more requests, and after `off()` it keeps one idle connection open until it settles.
- **A handler may run twice after a bus restart,** so it must be idempotent by `id`.
- **Requests made before `respond` are missed,** and on a persistent topic a bus restart before the first commit can miss the requests in flight (decision 10).
- **Between this ADR and L6's code,** `agent.no-responder` says what the code does today and links to `bus.host-responder-counts`, which says what L6 changes. The plan's L6 row lists its `amended` event, and `0.3.0`'s version PR checks that none is left. *(Corrected 2026-12-23: one rule and one `amended` event, not two. L6's code is #678, merged 2026-12-10.)*

## Alternatives considered

- **Amend ADR 0022 instead of writing a new ADR.** Not taken: ADR 0022 is Proposed for M12 Tauri, in a later minor, and this ships in `0.3.0`.
- **The rules in `agents.json`,** next to `agent.kernel-request`. Not taken: respond isn't about agents, and decision 2 keeps it off tools.
- **The record as the handler's argument** (`(record, { signal })`), or the record and an explicit `kernel.reply(record, value)`, as an isolate does. Not taken: every handler would read `record.value` and `record.req.id`, and an explicit reply adds a second public call that a handler can forget.
- **Checking nothing at the call,** as `kernel.subscribe` does. Rejected: a responder on a topic with no `reply` schema would be registered and could never reply, and the mistake would show only as callers timing out.
- **Several host responders per topic,** or a second `respond` replacing the first. Rejected: with several, every handler runs on every request, and a silent replace lets a library and the app take each other's topic.
- **Allowing topics exposed to agents,** with a dev warning or for `readOnly` tools only. Rejected: it reverses ADR 0018's rejection of a host-side tool handler through a side door.
- **A new host-to-bus reply message on the control port.** Rejected: the broker would need a way to take a reply for a named recipient, a protocol addition and broker code for the same result.
- **Short-circuiting the host's request to its own responder** in the kernel. Rejected: no record, no check by the broker, and a request that inspection never sees. Refusing it was also turned down: a host feature that both asks and answers would need a second topic.
- **The host responder first,** with isolate deliveries held until it declines. Rejected: new broker logic, and a delay for every isolate responder. **Refusing `respond` when an isolate may subscribe to the topic** was rejected too: a grant says an isolate may read the topic, not that it answers.
- **A new error code sent at once when a handler fails,** such as `responder_failed`. Not taken: it needs a failure path in the broker, a new code and an isolate call to send it, which grows the seam. A failure reply for both sides is in [would-like](../would-like.md). **A reply that fails the schema on purpose,** so the caller gets `reply_invalid` fast, was rejected: it lies about the cause.
- **Counting a host responder only while it's bound to a running bus.** Rejected: a request made during a bus restart would fail at once although it would be answered once the new bus is up.
- **Changing `agent.no-responder`'s statement in this ADR's PR.** Rejected: the registry would say the host counts its own responders while the code, the TSDoc and the guides say it doesn't. **Leaving every rule change to L6** was rejected too: an ADR change updates the rules in the same PR.
- **One handler at a time,** as an isolate's subscription runs. Rejected: one slow request delays every request behind it, and one hung handler blocks the topic at once. **Committing on arrival,** as `kernel.subscribe` does, was rejected: nothing bounds how many handlers run at once, and after a restart a persistent topic skips requests that were still running.
- **Closing the connection at `off()`.** Rejected: every caller in flight waits out its timeout for work that was nearly done.
- **A drain time after `off()`,** such as 30 s, or each request's own deadline. Rejected: timeouts have no upper bound, so a caller that asked for 60 s could lose a reply `off()` promised, and a per-request deadline needs a new field in `req` and broker changes.
- **The app registering its responders again after a bus restart,** through an event. Rejected: every app would write the same lines, and forgetting them breaks responders after the first bus crash.
- **`signal` aborting only on `kernel.destroy()`.** Rejected: after a bus crash a long handler keeps working for a reply that is dropped. **Aborting when the caller times out or aborts** needs the broker to tell every recipient, a new message for hosts and isolates; it's in [would-like](../would-like.md).
- **Reading from `earliest`,** with or without a filter for open requests. Rejected: every retained request, answered or expired ones included, would reach the handler again, or the broker would need a new filter for a case the call order already avoids.
