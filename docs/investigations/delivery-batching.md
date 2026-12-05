# Investigation: batching bus traffic across tasks

- **Date:** 2026-12-05
- **Plan:** [M5b Delivery batching](../plans/m5b-delivery-batching.md), work items 3 and 4. The decision is [ADR 0028](../adr/0028-delivery-batching.md) (Proposed).
- **Question:** can the TS engine reach the [design §9](../design/system-design.md#9-performance-budgets) budget of at least 50,000 records/s delivered (1 publisher, 10 subscribers, 200-byte records) by batching bus messages across tasks, without making a single interactive record slower, and without changing ordering or backpressure?
- **Answer:** yes, on all three engines, with two changes together:
  - **Publish batching (prototype A):** the bus client sends the publishes made in one microtask as one message, and the broker answers them with one message.
  - **Adaptive delivery (prototype B, adaptive mode, 1 ms window):** a subscription that got nothing in the last window gets a record at once; one that did waits up to 1 ms, or until 64 records are ready.

  Each half covers a case the other misses. A publisher that sends bursts gains from A. A publisher that sends one record per task, the shape the plant dashboard has, gains only from B. Neither half, nor both together, made a lone record or click-to-paint slower beyond the 1 ms limit the spike set.

## Findings

Bench machine 1 (x64 CPU, 4 cores capped at 2.0 GHz, bench mode), Playwright 1.65.1 with Chromium 159, Firefox 159 and WebKit 27.2. Five rounds, the six builds alternating in each round. Medians, with the spread as (max − min) / median.

**1 publisher, 10 subscribers, memory topic (the gated case), records/s delivered:**

| Build | Chromium | Firefox | WebKit |
| --- | --- | --- | --- |
| `main` | 71,109 | 26,969 | 105,597 (±49%) |
| A: publish batching | 416,146 | 229,358 | 325,203 |
| B: adaptive, 1 ms window | 206,633 | 69,589 | 213,220 |
| A+B | 414,680 | 228,050 | 325,733 |

**1 publisher sending one record per task, 10 subscribers, records/s delivered:**

| Build | Chromium | Firefox | WebKit |
| --- | --- | --- | --- |
| `main` | 68,854 | 26,571 | 89,807 (±23%) |
| A: publish batching | 68,731 | 26,350 | 94,877 |
| B: adaptive, 1 ms window | 209,161 | 69,372 | 200,200 |
| A+B | 212,721 | 68,705 | 195,886 |

- **The budget is met on all three engines with A+B:** the gated memory case is at least 228,050 records/s, and the one-record-per-task case at least 68,705, against 50,000. On `main`, Firefox misses it on both (26,969 and 26,571).
- **A gives the larger gain when records arrive in bursts:** 5.8× on Chromium and 8.5× on Firefox for the gated case. It does nothing when they arrive one per task (−1% to +6%), because there's nothing in the same microtask to batch.
- **B is the only change that helps one record per task:** 3.0× on Chromium, 2.6× on Firefox and 2.2× on WebKit. Median delivery latency in that case drops from 70 to 23 ms on Chromium and from 181 to 68 ms on Firefox (49 ms with A+B).
- **B's window has to be a time on Firefox.** With a `MessageChannel` tick as the window, B gains 2.0× to 3.1× on Chromium and WebKit and nothing on Firefox (−4% to −2%). With 1 ms it gains on all three.
- **A single idle record is not slower.** Its median, publish to delivery, is 0.4 to 0.6 ms on Chromium for every build (0.5 on `main`) and 1 ms on Firefox for every build. On WebKit it reads 2 ms for A, B tick, B fixed and A+B against 1 ms on `main`, and 1 ms for B adaptive 1 ms. WebKit's clock reads whole milliseconds here, so +1 ms is one tick and sits on the limit, not over it.
- **Click-to-paint is unchanged.** Overhead p95 is 17.2 to 17.5 ms on Chromium, 13 to 14 ms on Firefox and 0 to 1 ms on WebKit for every build. None trips the gate's rule (more than 10% or twice the spread, and at least 2 ms).
- **Batching also steadies WebKit.** Its spread on the gated memory case is ±49% on `main` and 0 to 4% with any batching.

### Every case, every build

The A+B row is the recommendation. "B tick" is B adaptive with a `MessageChannel` tick, "B fixed" is B fixed with a tick.

**Chromium, records/s delivered unless stated:**

| Case | `main` | A | B tick | B 1 ms | B fixed | A+B |
| --- | --- | --- | --- | --- | --- | --- |
| Memory, 10 subscribers (gated) | 71,109 ±1% | 416,146 ±3% | 216,029 ±2% | 206,633 ±5% | 216,849 ±3% | 414,680 ±3% |
| Persistent, 10 subscribers (gated) | 61,732 ±3% | 233,727 ±2% | 158,718 ±3% | 158,454 ±1% | 159,058 ±1% | 230,150 ±2% |
| Memory, 1 subscriber | 32,321 ±5% | 100,503 ±2% | 49,128 ±3% | 48,414 ±4% | 49,104 ±3% | 100,000 ±3% |
| Memory, 50 subscribers | 75,694 ±5% | 434,216 ±4% | 275,368 ±4% | 281,373 ±2% | 276,396 ±2% | 433,182 ±1% |
| Memory, 100 subscribers | 59,186 ±2% | 337,439 ±3% | 245,519 ±4% | 248,416 ±2% | 245,308 ±2% | 340,832 ±3% |
| One record per task, 10 subscribers | 68,854 ±0% | 68,731 ±3% | 216,006 ±3% | 209,161 ±7% | 216,732 ±2% | 212,721 ±3% |
| One record per task, latency p50 (ms) | 70.4 | 70.4 | 22.9 | 23.2 | 22.6 | 23.3 |
| Zod schema, 10 subscribers | 70,582 ±2% | 406,091 ±2% | 211,394 ±4% | 211,260 ±1% | 213,061 ±2% | 403,959 ±4% |
| Single record p50 / p95 (ms) | 0.5 / 0.7 | 0.5 / 0.7 | 0.4 / 0.6 | 0.6 / 0.8 | 0.5 / 0.8 | 0.6 / 0.8 |
| Click-to-paint overhead p95, aligned (ms) | 17.3 | 17.3 | 17.2 | 17.5 | 17.2 | 17.4 |

**Firefox:**

| Case | `main` | A | B tick | B 1 ms | B fixed | A+B |
| --- | --- | --- | --- | --- | --- | --- |
| Memory, 10 subscribers (gated) | 26,969 ±1% | 229,358 ±3% | 26,048 ±1% | 69,589 ±2% | 26,427 ±2% | 228,050 ±2% |
| Persistent, 10 subscribers (gated) | 12,548 ±14% | 90,171 ±2% | 12,097 ±5% | 28,686 ±10% | 12,868 ±22% | 89,166 ±4% |
| Memory, 1 subscriber | 10,106 ±2% | 30,864 ±0% | 8,830 ±4% | 11,675 ±1% | 8,684 ±2% | 30,864 ±2% |
| Memory, 50 subscribers | 25,297 ±1% | 312,012 ±2% | 24,826 ±1% | 64,454 ±5% | 25,224 ±1% | 308,642 ±3% |
| Memory, 100 subscribers | 19,434 ±2% | 258,398 ±2% | 19,155 ±3% | 27,937 ±1% | 19,616 ±3% | 255,754 ±6% |
| One record per task, 10 subscribers | 26,571 ±2% | 26,350 ±2% | 25,566 ±3% | 69,372 ±2% | 25,830 ±2% | 68,705 ±2% |
| One record per task, latency p50 (ms) | 181 | 182 | 189 | 68 | 187 | 49 (±31%) |
| Zod schema, 10 subscribers | 27,082 ±1% | 243,605 ±4% | 25,813 ±3% | 69,638 ±3% | 26,219 ±1% | 242,131 ±2% |
| Single record p50 / p95 (ms) | 1 / 2 | 1 / 2 | 1 / 2 | 1 / 2 | 1 / 2 | 1 / 2 |
| Click-to-paint overhead p95, aligned (ms) | 13 | 13 | 14 | 13 | 14 | 13 |

**WebKit:**

| Case | `main` | A | B tick | B 1 ms | B fixed | A+B |
| --- | --- | --- | --- | --- | --- | --- |
| Memory, 10 subscribers (gated) | 105,597 ±49% | 325,203 ±2% | 213,447 ±2% | 213,220 ±3% | 213,675 ±4% | 325,733 ±0% |
| Persistent, 10 subscribers (gated, on memory) | 96,899 ±32% | 305,810 ±2% | 199,402 ±4% | 200,803 ±3% | 202,634 ±4% | 306,748 ±3% |
| Memory, 1 subscriber | 35,211 ±6% | 82,645 ±4% | 42,017 ±3% | 40,568 ±6% | 42,017 ±4% | 80,972 ±2% |
| Memory, 50 subscribers | 65,595 ±6% | 348,432 ±3% | 265,252 ±5% | 267,738 ±3% | 265,957 ±3% | 347,222 ±1% |
| Memory, 100 subscribers | 49,395 ±9% | 278,552 ±4% | 207,900 ±5% | 207,469 ±4% | 208,333 ±3% | 282,486 ±4% |
| One record per task, 10 subscribers | 89,807 ±23% | 94,877 ±19% | 200,200 ±1% | 200,200 ±5% | 199,203 ±2% | 195,886 ±2% |
| One record per task, latency p50 (ms) | 54 | 50 | 20 | 20 | 21 | 20 |
| Zod schema, 10 subscribers | 110,742 ±49% | 317,460 ±4% | 209,205 ±1% | 207,039 ±2% | 210,526 ±1% | 314,961 ±2% |
| Single record p50 / p95 (ms) | 1 / 2 | 2 / 2 | 2 / 2 | 1 / 2 | 2 / 2 | 2 / 2 |
| Click-to-paint overhead p95, aligned (ms) | 1 | 1 | 1 | 1 | 1 | 1 |

The memory topic at 10 subscribers also runs as a matrix case beside the gated one. Its figures are within a few percent of the gated case's and aren't repeated here.

## Recommendation

Build both halves, A+B, as [ADR 0028](../adr/0028-delivery-batching.md) describes:

1. **Publish batching:** the publishes an isolate makes in one microtask leave as one `publishes` message and come back as one `results` message. A lone publish still goes as `publish`. Without this half, a burst costs one message each way per record, and the gated case stays at about 207,000 records/s on Chromium and 70,000 on Firefox (B alone).
2. **Adaptive delivery with a 1 ms window and a cap of 64 records:** a subscription or group that got no `deliver` in the current window gets a record at once. One that did waits for the window's end or for 64 records. Without this half, a publisher that sends one record per task gets nothing (A alone: 68,731 on Chromium, 26,350 on Firefox).

Not recommended:

- **B with a `MessageChannel` tick:** it gains nothing on Firefox.
- **B fixed (every delivery waits for the window):** the tick version gains nothing on Firefox either, and the 1 ms version made a single record 1 ms slower on Chromium in the dev-machine runs (1.3 ms against 0.3), so it wasn't run on bench machine 1.

## What M10 Bus pacing still has to show

These benches use one synthetic publisher and its subscribers. The spike didn't measure the plant or markets dashboards (decision 9). [M10 Bus pacing](../plans/m10-bus-pacing.md), which builds this, has to show on bench machine 1:

- port messages per second on plant (`matched`, 5 kHz) and markets, before and after;
- click-to-paint and the apps' own figures unchanged;
- whether its own candidates (pacing chosen by the subscriber, linger on the publisher) still add anything on top.

The [plant CPU investigation](plant-cpu.md) found that most of a port message's cost doesn't depend on its size. That is the reason to expect fewer messages to show as less CPU, but this spike measured throughput and latency, not CPU.

## Method

- **Builds:** `main` at `598aaf1`; prototype A on `spike/m5b-a` (`8067349`) with the one-record-per-task case picked from `598aaf1`; prototype B on `spike/m5b-b` (`a3725c3`) in three modes; A+B on `spike/m5b-ab` (`a0cb0ec`). Each prototype sits behind an internal flag the bench turns on (`BENCH_VARIANT`). The spike branches aren't merged.
- **Benches:** `bench/throughput` with `BENCH_MATRIX=1` (the [matrix](../../bench/README.md#the-throughput-matrix-m5b)) and `bench/click-to-paint`, in the gate's image, with `--network none`, on cores 2, 4, 6 and 8 at 2.0 GHz.
- **Run:** 2026-12-05, 08:34 to 11:00 UTC, one bench-mode window of 2 h 26 min. Five rounds; in each round every build ran both benches, in an order that changed each round. 60 bench runs, none failed.
- **Check against the gate:** `main`'s gated memory case in this block is 71,109 on Chromium and 26,969 on Firefox, against 70,589 and 27,163 in the [`0.2.0` baseline](../../bench/baselines/0.2.0.json).
- **Tests:** each prototype passes the engine conformance suite and the M2 broker unit tests with its flag off and with it forced on. With the flag forced on, the only failures are tests that count messages or read a record with no wait; they expect the old message shape or timing, not different records.

## Caveats

- **The flat-out publisher is A's best case.** It sends up to 500 publishes in one synchronous loop, and one `results` settles them all, so the next 500 go out in the same task. Real apps publish in bursts less often. The one-record-per-task case is the other end; apps fall between the two.
- **WebKit's single record reads +1 ms** for four builds, on a clock with 1 ms steps. That's exactly the limit, not over it. A finer clock would tell whether it's real.
- **WebKit's persistent topic ran on memory** in every round (`open_failed`), so its persistent figures are memory figures.
- **Firefox's persistent figures vary** by ±14% on `main` and ±22% for B fixed.
- **Zod:** delivered records/s with a Zod schema follow the build as without it. The bus takes 165 to 174 ms to become ready on Chromium, 222 to 263 ms on Firefox and 188 to 206 ms on WebKit with Zod, whatever the build. On the dev machine the hand-built validator took 24 to 34 ms, so Zod costs about 140 to 230 ms at start-up here. This answers the M2 risk about contract load time; it's a start-up cost, not a per-record one.
- **Dev-machine figures aren't used** here. They pointed the same way but varied by up to 2× between runs of the same case.
- **Host publishes** (`kernel.publish`) aren't batched by prototype A, and no case measures them.
