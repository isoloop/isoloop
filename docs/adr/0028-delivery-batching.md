# ADR 0028: Batching bus traffic across tasks

- **Status:** Accepted 2026-12-05 (proposed the same day), after the maintainer reviewed the bench machine 1 figures and the trade-offs (isoloop#586). Amended 2026-12-05 (accepted the same day), from the M10 Bus pacing grilling (Q1–Q10, yes to all): the delivery setting, the window under sustained load, the delivery counter and hidden tabs (decision 5).
- **Date:** 2026-12-05
- **Amends:** [design §6.3](../design/system-design.md#63-broker), delivery and backpressure: `deliver` batches are coalesced across tasks under load, and publishes travel together. Adds to the bus port's messages in [design §3](../design/system-design.md#3-isoloopprotocol).
- **Evidence:** [delivery batching investigation](../investigations/delivery-batching.md) (bench machine 1, 2026-12-05); the spike branches `spike/m5b-a`, `spike/m5b-b` and `spike/m5b-ab`, not merged.
- **Plan:** [M5b Delivery batching](../plans/m5b-delivery-batching.md). [M10 Bus pacing](../plans/m10-bus-pacing.md) builds it.

## Context

Design §6.3 coalesces `deliver` batches per microtask. Each `publish` reaches the bus worker as its own task, so in practice a batch holds one record, and every record costs one `result` plus one `deliver` per subscriber. On bench machine 1, with 1 publisher, 10 subscribers and 200-byte records on a memory topic, `main` delivers 71,109 records/s on Chromium, 26,969 on Firefox and 105,597 on WebKit (±49%). The design §9 budget is at least 50,000, so Firefox misses it.

[ADR 0016](0016-fewer-messages-per-record.md) tried batching what a port sends within one task. It cut port messages by 3–5% and was removed: records rarely arrive in the same task. So a batch has to span tasks, or the records have to arrive together in the first place.

The M5b spike built two prototypes and measured them, alone and together, on bench machine 1 (five rounds, three engines):

- **A, publish batching on the client:** the publishes made in one microtask go out as one message, answered by one message.
- **B, coalescing on the broker:** a `deliver` waits for a window, either always (`fixed`) or only after a recent delivery (`adaptive`), with a `MessageChannel` tick or 1 ms as the window.

A gains 5.8× (Chromium) and 8.5× (Firefox) when a publisher sends bursts, and nothing when it sends one record per task. B adaptive with a 1 ms window gains 2.6× to 3.0× in both shapes. Together they deliver at least 228,050 records/s on the gated case and 68,705 with one record per task, on every engine. A single idle record and click-to-paint stay within the spike's limits on every engine (the investigation has the figures).

The spike's latency rule (M5b decision 2): a change is out if the gate's click-to-paint flags a regression, or if a single record to an idle subscriber gets more than 1 ms slower at the median.

## Decision

### 1. Publishes made in one microtask travel together

1. The bus client holds the publishes an isolate makes until the end of the microtask. If it holds one, it sends a `publish` as today. If it holds more, it sends one `publishes { records: { id, topic, key?, value, epoch?, seq? }[] }`, each record with its own call `id`. Records in one message may go to different topics.
2. The broker runs each record through the publish pipeline in array order, exactly as if it had come as its own `publish`: ACL, topic, size, schema, duplicate check, encode, append. Each record succeeds or fails on its own, and a failure rejects only that record's promise.
3. The broker answers the records it settles in the same microtask with one `results { results: { re, p }[] }` per connection, one entry per record. A persistent topic's records are answered once their batch is on disk, as today, so their entries may come in a later `results`.
4. Anything else the client sends while publishes are held (a `request`, `subscribe`, `commits`, `reply`) sends the held publishes first, so the order on the port is the order of the calls.
5. Each held publish counts against the client's 1,000-call limit as today, and in the bus worker's buffer before boot each record of a `publishes` counts as one.
6. After a bus restart, held publishes are re-sent once, in order, on the new port, each with its `(epoch, seq)`. Persistent topics drop duplicates as today ([ADR 0007](0007-bus-worker-supervision.md), step 5).
7. `request` isn't batched: its timeout stays per call. The host's `kernel.publish` isn't batched either.

Rules: `bus.publish-batching`

### 2. Deliveries wait only when a subscription is busy

1. Each subscription and each consumer group has a **window** of 1 ms. A subscription or group that sent no `deliver` in the current window gets a new record at once, on today's microtask path. Sending a `deliver` opens a window; records that arrive while it's open wait for its end and go out together.
2. A waiting subscription sends at once when 64 records are ready, whatever the window. 64 is today's batch size.
3. When a window ends with nothing to send, the subscription is idle again, and its next record goes out at once.
4. **Why "idle" isn't measured from commits or credit:** clients commit every 100 ms by default (`commitIntervalMs`, ADR 0016), so nearly every active subscription has uncommitted records. Using them as the signal would make a lone record wait. Credit still pauses a subscription at 0 as today, and the window changes only when the pump runs.
5. **Why 1 ms and not a `MessageChannel` tick:** a tick gains nothing on Firefox (−4% to −2%), and 1 ms gains on all three engines.
6. Groups keep their per-key order: a group has its own window and runs the same pump. Gap notices, credits, redelivery and the `seq` on each delivery are unchanged. A window that ends after its subscription was dropped, replaced or detached sends nothing.

Rules: `bus.adaptive-delivery`

### 3. No protocol version and no capability check

`publishes` and `results` are added to the bus port's messages without changing `PROTOCOL.v`, and neither side asks the other whether it understands them. The bus worker and the bus client always come from the same build: the bus client is created by the bootstrap, which ships with the host, and an isolate built apart gets it from the host's bootstrap too ([ADR 0012](0012-isolates-built-apart.md), point 2). An older bus can't meet a newer client in one app, so a check would never fail. This is the same reasoning as ADR 0016, point 6.

Rules: `bus.batching-same-build`

### 4. The throughput budget stays at 50,000 records/s

Design §9 keeps its budget of at least 50,000 records/s delivered (TS engine, 10 subscribers, 200-byte records). With this decision it's met on all three engines in both publish shapes the spike measured. It becomes a floor of the benchmark gate once a release with this design meets it on bench machine 1, like the memory budgets at `0.2.0`, and not before.

Rules: `bus.throughput-budget`

### 5. Amended 2026-12-05: a setting, the real window, a counter and hidden tabs

From the [M10 Bus pacing](../plans/m10-bus-pacing.md) grilling (Q1–Q10, yes to all).

1. **One setting:** `KernelConfig.bus.delivery?: { windowMs?: number; max?: number }`, `@experimental`. It defaults to decision 2's values, 1 ms and 64. `windowMs: 0` turns adaptive delivery off, so every record goes out on today's microtask path. It replaces the internal switch the spike used. It's host configuration, not part of the isolate seam. Publish batching (decision 1) has no setting: it gathers one microtask, which leaves nothing to tune.
2. **The window under sustained load is about 4 ms.** The window is a `setTimeout`. On a stream that stays busy, each window's timer is set from inside the previous one's callback, and browsers raise a nested timer under 4 ms to 4 ms once the nesting passes 5 levels, in workers too. So a busy stream runs on windows of about 4 ms, and the bench machine 1 figures were measured that way. The behaviour is kept and documented as it is; a lone record still goes out at once. M10's broker task measures the real gap between deliveries in a browser test.
3. **A delivery counter:** the bus metrics gain, per subscription and group, deliveries per second and records per delivery, `@experimental`. They count on all three engines, which a browser trace of port messages doesn't.
4. **Devtools shows pacing when it's set:** when `KernelConfig.bus.delivery` is set, the devtools bus view shows the window and cap, and two columns per subscription, deliveries per second and records per delivery. When it isn't set, the columns stay hidden; the numbers are still in the feed.
5. **Hidden tabs:** browsers may slow timers in a hidden page, up to about 1 s. M10 measures, per engine, whether that reaches the bus worker's timers. If it does, adaptive delivery turns off while the page is hidden, so a slow stream never waits for a throttled timer.

Rules: `bus.delivery-setting`, `bus.delivery-counter`, `bus.delivery-devtools`, `bus.adaptive-delivery` (amended)

## Consequences

- **Throughput:** on bench machine 1, the gated case goes from 26,969 to 228,050 records/s on Firefox, and from 71,109 to 414,680 on Chromium. A publisher that sends one record per task goes from 26,571 to 68,705 on Firefox.
- **Latency under load drops:** with one record per task, median delivery latency goes from 181 to 49 ms on Firefox and from 70 to 23 ms on Chromium.
- **A busy stream waits up to about 4 ms per delivery.** A record that arrives while its subscription's window is open is delivered up to one window later than today: 1 ms as set, about 4 ms once browsers clamp a sustained stream's timer (decision 5). A lone record isn't.
- **Two more message types** on the bus port, and a timer per busy subscription in the bus worker.
- **Tests that count port messages** or read a record right after `publish` with no wait need updating; they assume one message per record.
- **No codemod:** nothing that exists changes. The bus port's messages are internal, and the seam is untouched ([ADR 0019](0019-versioning-and-releases.md), decision 10, applies to API breaks only). `KernelConfig` gains one `@experimental` option (decision 5), an addition.
- **Not yet measured on apps:** plant and markets port messages, and CPU, are M10 Bus pacing's to measure on bench machine 1, with click-to-paint unchanged. M10's plan, rewritten from this ADR, defers its own candidates (pacing chosen by the subscriber, linger on the publisher) until those measurements show whether they still add anything.
- **The shared-memory engine** (M5, `0.4.0`) is compared against this design on the same benches. Hosts that can't be cross-origin isolated keep this path whatever M5 finds.

## Alternatives considered

- **Only publish batching (A):** gains nothing when records arrive one per task, which is the plant dashboard's shape.
- **Only adaptive delivery (B):** leaves a burst at one message each way per record; the gated case stays at 206,633 records/s on Chromium and 69,589 on Firefox, against about 414,000 and 228,000 with both.
- **Fixed coalescing:** every delivery waits for the window. With a tick it gains nothing on Firefox; with 1 ms it made a single record about 1 ms slower on Chromium in the dev-machine runs (1.3 ms against 0.3), which the latency rule rules out.
- **A `MessageChannel` tick as the window:** gains nothing on Firefox.
- **Batching `result` replies across tasks without publish batching:** not built. With A, the replies to a burst already come as one message, and with one record per task, A+B already meets the budget.
- **A protocol version bump, or asking the bus whether it knows `publishes`:** guards against an older bus that can't occur in one build (decision 3).
- **Recalibrating the §9 budget down:** not needed; the budget is met.
