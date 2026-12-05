# M5b: Delivery batching spike

**Goal:** find out whether batching bus traffic across tasks, rather than only within one microtask, gets the TS engine to the [design §9](../design/system-design.md#9-performance-budgets) budget of ≥ 50k records/s delivered. The batching must not cost interactive latency, ordering or backpressure. Then decide, with an ADR, whether [design §6.3](../design/system-design.md#63-broker) changes.

**Done when:** the findings are written up in `docs/investigations/delivery-batching.md` and the user has accepted one of two outcomes: an ADR that amends §6.3 (and the protocol, if needed), or a recalibrated §9 budget with the reason.

**Depends on:** [M13 Benchmark gate](m13-benchmark-gate.md)'s runner, budgets and `0.2.0` baseline (its tasks 2–4), so the spike's figures compare with those of [M5 Shared-memory engine](m5-shared-memory-engine.md) in `0.4.0`, measured on the same gate. Runs in `0.3.0`, before [M5 Shared-memory engine](m5-shared-memory-engine.md) (the [releases table](roadmap.md#releases), decided 2026-11-24). The `deliver` path it measures stays the only path on hosts that can't be cross-origin isolated, GitHub Pages among them ([engine constraint 5](../investigations/engine-constraints.md#5-shared-memory-and-memory-measurement-need-cross-origin-isolation)), whatever M5 finds. The spike extends `bench/throughput` to 10/50/100 subscribers itself, and M5 reuses those benches to measure batching against the shared-memory engine. Its write-up shapes [M10 Bus pacing](m10-bus-pacing.md), whose plan is written after it.

This is a spike: prototypes live on a `spike/m5b-*` branch and aren't merged. That's the same pattern as the Remote DOM spike in M1 task 4. Work that comes out of the decision gets its own tasks.

## Why

The M2 throughput bench (task 13, [#50](https://github.com/isoloop/isoloop/pull/50)) measured, on Chromium with 1 publisher, 10 subscribers and 200-byte records:

| | Local (WSL2) | CI |
| --- | --- | --- |
| Delivered | 36,670 records/s | 45,498 records/s |
| Published | 3,668/s | 4,552/s |
| Delivery latency p50 / p95 | 137 / 143 ms | 109 / 125 ms |

Here is where the time goes. Each `publish` reaches the bus worker as its own task. The broker coalesces `deliver` batches per microtask (`#schedule` in `packages/bus/src/broker.ts`), so a batch never holds more than one record. Each record therefore costs one `result` post plus one `deliver` post per subscriber: 11 `postMessage`s for 10 subscribers. The latency is mostly queueing, because the bench keeps up to 500 publishes unanswered and they wait behind each other.

The plant dashboard shows the same shape (the [plant CPU investigation](../investigations/plant-cpu.md), 2026-11-11, `matched` at 5 kHz on the bench server):

- **Port messages:** about 2,390 a second for Isoloop, against 34 for the native + workers build (whose own `postMessage`s hardly show in that count).
- **Messaging costs more than the whole gap:** +167 ms/s against native + workers, and about two thirds of a message's cost doesn't depend on its size.
- **Batching per port per task** ([ADR 0016](../adr/0016-fewer-messages-per-record.md), decision 3) cut port messages by only 3% and was removed: records rarely arrive in the same task, so a window has to span several tasks to gather them.

## Candidates

1. **Broker-side coalescing across tasks:** hold a subscription's pump until a batch fills (64 records) or a short window passes. The window could be a `setTimeout(0)`, a `MessageChannel` tick, or a fixed time such as ≤ 1 ms.
2. **Client-side publish batching:** `BusClient` gathers the publishes made in one microtask into a single `publish` message with several records. The broker then gets them in one task and today's coalescing works as designed. This needs a protocol change.
3. **Batched `result` replies:** one `result` message settles several publishes.
4. **Adaptive:** send at once while a subscription is idle, and coalesce only under load (when the previous batch is still unacknowledged or there's backlog). Interactive single records keep their latency.
5. **A combination** of the above.

## Questions to answer

- Throughput gained per candidate, at 10/50/100 subscribers, on Chromium, Firefox and WebKit, on the TS engine (M5 repeats it on its own).
- Latency added to a single interactive record, such as a click that publishes and a visual isolate that renders it. The [click-to-paint](../investigations/click-to-paint-latency.md) budget is one frame, and batching must not eat into it.
- Effects on credits and `gap` notices, per-key order in groups, request/response timeouts, and `deliver` batches crossing a bus restart (`reattach`).
- Whether the gain survives a real schema. The M2 bench uses hand-built validators; run it with Zod as well. That also answers the M2 risk about how long Zod-based contracts take to load.
- Cost in code and protocol: a new message shape needs a protocol version bump (`isoloop-dom@1` isn't affected, but the bus wire format is).

## Decisions (2026-12-05, grilled, maintainer yes to all)

1. **Two prototypes, then both.** Prototype A is client publish batching with one `result` per batch (candidates 2 and 3). Prototype B is broker coalescing with a `mode` of `fixed` or `adaptive` (candidates 1 and 4). Then A+B together (candidate 5). A goes first.
2. **Latency limit.** A candidate is out if the gate's click-to-paint flags a regression, or if the single-record case (1 publish, 1 idle subscriber, publish to delivery) gets more than 1 ms slower at the median. An idle record never waits for a window.
3. **Engines.** Chromium, Firefox and WebKit are all measured. Chromium and Firefox decide; WebKit is reported with its spread.
4. **Matrix.** The memory topic at 1, 10, 50 and 100 subscribers, and the persistent topic at 10. The gated 10-subscriber case stays unchanged. The new cases are reported, not gated.
5. **Fixed window.** A `MessageChannel` tick with a cap of 64 records. The window is a flag value, so 1 ms can be tried in the same run.
6. **Zod.** One case: 10 subscribers, memory topic, the baseline against the best candidate, with the contract load time. Not gated.
7. **How the runs go.** The prototypes pass the conformance suite and the broker tests locally first. Then one block of runs on the maintainer's word (baseline, A, B fixed, B adaptive, A+B, the full matrix), through a fork, about 1.5 to 2 hours in bench mode.
8. **When a candidate pays.** Firefox at 10 subscribers rises by at least 20%, it passes decision 2, and the conformance suite and the M2 broker tests pass unchanged. Whether the result meets 50k or recalibrates §9 is the write-up's and the ADR's call.
9. **Port-message counts.** Plant and markets counts stay with [M10 Bus pacing](m10-bus-pacing.md). The write-up names the gap.

## Main work items

1. **Bench matrix** (done, `bench/throughput` with `BENCH_MATRIX=1`; see the [bench README](../../bench/README.md#the-throughput-matrix-m5b)): the memory topic at 1, 10, 50 and 100 subscribers, a single-record latency case and a Zod case, none of them gated. `BENCH_VARIANT` labels a run, which stands in for the candidate switch until the prototypes bring their flags.
2. **Prototypes** (done, not merged): A, publish batching, on `spike/m5b-a`; B, broker coalescing in `fixed` and `adaptive` modes, on `spike/m5b-b`; A+B on `spike/m5b-ab`. A one-record-per-task case joined the matrix (#585). All six builds ran on bench machine 1 on 2026-12-05, five rounds on three engines.
3. **Write-up** (in review): [delivery batching investigation](../investigations/delivery-batching.md). A+B meets the 50,000 records/s budget on all three engines in both publish shapes, with a single record and click-to-paint within the limit.
4. **Decision** (in review): [ADR 0028](../adr/0028-delivery-batching.md), Proposed: publish batching plus adaptive delivery with a 1 ms window, no protocol version change, the §9 budget kept. [M10 Bus pacing](m10-bus-pacing.md) builds it once accepted.

## Open risks

- With the SAB engine in place, the `deliver` path may become a fallback that few hosts use. If so, the spike may conclude that only publish batching (candidates 2 and 3) is worth doing.
- A fixed time window trades latency for throughput everywhere. Prefer the adaptive approach unless the numbers rule it out.
