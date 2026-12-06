# M10: Bus pacing

**Goal:** fewer bus messages for the same work. M10 builds [ADR 0028](../adr/0028-delivery-batching.md): the publishes an isolate makes in one microtask travel as one message, and a busy subscription's deliveries wait for a short window and go out together. It adds one `@experimental` setting for the window, a delivery counter in the bus metrics, and devtools columns that show pacing when the setting is used. Every record, the order, offsets and at-least-once delivery are kept.

**Done when:** ADR 0028 and its amendment ship in `0.3.0`, with the setting, the counter and the devtools columns `@experimental`; plant and markets are measured before and after on bench machine 1, with port messages split by type, click-to-paint and missed frames on all three engines, and the result is written up, whatever it shows.

**Status:** Done (2026-12-06). Tasks 1–5 merged and the [write-up](../investigations/bus-pacing.md) accepted, with the decisions of 2026-12-06 below. The maintainer's hidden-tab check is done (2026-12-06, [results](#hidden-tab-check)): "window off while hidden" isn't needed. Outside M10: the site copy in isoloop/web#391, which ships with `0.3.0`.

**Depends on:** [M5b Delivery batching](m5b-delivery-batching.md) (done 2026-12-05, ADR 0028). In `0.3.0` (the [releases table](roadmap.md#releases)). It doesn't wait for [M14 Big-file split](m14-big-file-split.md) (decision 7).

Added 2026-11-24 as an outline; rewritten and grilled on 2026-12-05, after M5b's write-up.

## What

- **Publish batching on the client** ([ADR 0028](../adr/0028-delivery-batching.md), decision 1): `publishes` and `results` on the bus port. A lone publish goes out as `publish`, as today.
- **Adaptive delivery in the broker** (decision 2): a subscription or group that sent nothing in its current window gets a record at once; a busy one waits for the window's end, or until 64 records are ready.
- **The setting, the counter and devtools** (ADR 0028, decision 5): `KernelConfig.bus.delivery`, deliveries per second and records per delivery in the bus metrics, and devtools columns shown when the setting is set.
- **The measurement on plant and markets,** which M5b left out (its decision 9).

The [delivery batching investigation](../investigations/delivery-batching.md) has the bench figures: with both halves, at least 228,050 records/s delivered on the gated case and 68,705 with one record per task, on every engine.

## Decisions (2026-12-05, grilled; maintainer, yes to all)

The first round (Q1–Q8) was reviewed by a separate agent and an advisor before the maintainer answered; the second round (Q1–Q10) took in their findings.

1. **Always on, with one setting.** Batching ships on by default. `KernelConfig.bus.delivery?: { windowMs?, max? }`, `@experimental`, defaults to 1 ms and 64; `windowMs: 0` turns adaptive delivery off. It replaces the spike's internal switch and its environment override. Publish batching has no setting: it gathers one microtask, which leaves nothing to tune. ADR 0028 is amended for it (decision 5 there).
2. **The window stays as measured: about 4 ms on a busy stream.** The window is a `setTimeout` set from inside the previous window's callback, so browsers raise it to 4 ms once the nesting passes 5 levels. The bench machine 1 figures were measured that way, and 4 ms serves M10's goal, fewer messages, better than a strict 1 ms. The docs say so plainly. Task 1 measures the real gap between deliveries in a browser test.
3. **Per-subscription pacing (`pace`) is deferred, with a trigger.** It comes back if, after task 5, plant's visual subscriptions average fewer than 2 records per delivery while being delivered to faster than the frame rate. A short design sketch stays below, so it can be built quickly if the trigger fires.
4. **Publisher linger is deferred, not dropped.** M10 is about message count. With one publish per task, each record still costs a `publish` and a `result`. Task 5 splits port messages by type; if `publish` and `result` are a large share on plant or markets, linger is the remaining lever. *Closed on 2026-12-06, not built:* see decision 11.
5. **The host's `kernel.publish` isn't batched in M10.** Plant and markets don't publish from the host page on their hot path (markets publishes once at start-up), batching it needs a new host-to-bus message on the worker's own channel (`packages/host/src/bus/controller.ts`, the `publish` path), and ADR 0028 leaves it out. It comes back only if task 5 shows host publishes are a real share.
6. **How M10 is measured:**
   - An `@experimental` counter per subscription and group in the bus metrics: deliveries per second and records per delivery. It counts on all three engines; a Chromium trace of port messages doesn't.
   - Port messages split by type: `deliver`, `publish` and `publishes`, `result` and `results`, `commits`, DOM batches.
   - A written prediction before the run, so the result reads against it.
   - Click-to-paint and missed frames on Chromium, Firefox and WebKit.
   - The run driver is checked into `bench/`, so the run can be repeated. M5b's block used a driver that isn't in the repo.
   - The "after" plant and markets come from a linked local build on an `isoloop/web` branch, so no npm publish is needed.
7. **Task order:** broker first, then the client, then the counter with devtools and the docs, then the measurement. Each PR fixes the tests it breaks. M10 doesn't wait for M14 Big-file split, which settles the 0.3.0 tracker's open decision D3: the window logic goes into its own module, `packages/bus/src/broker/pacing.ts`, next to `watch.ts`, so M14 has less to split.
8. **Devtools shows pacing when it's set.** When `KernelConfig.bus.delivery` is set, the bus view shows "Delivery: window N ms, cap M (set in `KernelConfig`)", plus two columns per subscription: deliveries per second and records per delivery. When it isn't set, the columns are hidden; the numbers are still in the feed.
9. **Hidden tabs:** browsers may slow timers in a hidden page, up to about 1 s. Task 1 measures, on each engine, whether that reaches the bus worker's timers. If it does, adaptive delivery turns off while the page is hidden. The choice is recorded either way.
10. **Groups, watchers and restarts:**
    - A consumer group shares one window, so a record for an idle member can wait one window when another member made it busy. Documented, not changed.
    - Watcher views stay unpaced. They have their own microtask scheduler (`packages/bus/src/broker/watch.ts`), and readers that want only the latest value are [M8 Watchers](m8-watchers.md)' job.
    - After a bus restart, held publishes are re-sent one by one, not batched. Restarts are rare.
11. **Publisher linger is closed, not built (2026-12-06).** Linger would hold an isolate's bus client's publishes for a short window across tasks while the isolate is busy. Plant's publishers send at most once per 25 to 50 ms: each feed runs `setInterval(tick, 25)`, with one vibration chunk per 50 ms and a scalars row per 200 ms; fft publishes once per vibration delivery, about every 51 ms; stats, health, fleet and timings publish once a second. A window of 1 to 4 ms never holds a second publish, so the predicted change is about −0.2% of `publish` and `result` messages, against the bar of at least 50%. Halving them would need a window of about 110 to 150 ms, which is 7 to 9 frames of delay. Same-instant publish batching (#589) stays. `KernelConfig.bus.delivery` also doesn't reach isolate bus clients today, so linger would have needed its own plumbing.
12. **[ADR 0016](../adr/0016-fewer-messages-per-record.md)'s rule stays (2026-12-06).** `bus.no-fire-and-forget-publish`: no `{ ack: false }` publish option. It isn't reopened. ADR 0028 isn't amended.
13. **A rule for later bus work (2026-12-06).** A message-count change must move CPU or something users see (click-to-paint, typing, frames) by more than the spread between rounds. Message count alone isn't a result. The evidence: markets' −48% port messages moved no user-visible figure beyond noise. The rule is also in the [plans index](README.md#conventions).

## Tasks

Each PR carries changesets for `@isoloop/bus`, `@isoloop/runtime`, `@isoloop/host` and `@isoloop/protocol` as it touches them, and the Site impact line. No codemod: nothing that exists changes ([ADR 0019](../adr/0019-versioning-and-releases.md), decision 10).

| # | Task | Built by | Review | Status |
| --- | --- | --- | --- | --- |
| 1 | Broker adaptive delivery: `broker/pacing.ts` (the window, hold, sent and arm logic, with injected timers), plain subscriptions and groups, `KernelConfig.bus.delivery` through the boot message, a browser test of the real gap between deliveries on a sustained stream, a hidden-tab test per engine (decision 9), and the broker tests it breaks | Opus fork | the session, then maintainer after | |
| 2 | Client publish batching: `publishes` and `results` in `@isoloop/protocol`, the bus client's hold and flush, the broker's receive and `results`, the pre-boot limit counted per record (see Risks), reattach re-sends, and the tests it breaks. Starts after task 1 merges: both edit `broker.ts` and the bus messages | Opus fork | the session, then maintainer after | |
| 3 | The delivery counter in the bus metrics and the inspection feed, and the devtools bus view's setting line and columns (decision 8) | Sonnet agent | the session | |
| 4 | Docs: the bus guide (grouped deliveries, the setting, the window under load, hidden tabs), design §3 and §6.3, the experimental docs page, a changelog note ("records may arrive grouped; don't assume one handler call per publish") | Sonnet agent | the session | |
| 5 | Measurement: the driver in `bench/`, the prediction, plant at 5 kHz under `matched` and markets at their default rate, before and after, on bench machine 1, run on the maintainer's word through a fork; the write-up | fork | maintainer | Done 2026-12-06 (driver #593); [write-up](../investigations/bus-pacing.md) |

Order: 1 → 2 → 3 and 4 → 5.

## Deferred, with triggers

| Item | Comes back when |
| --- | --- |
| Pacing chosen by the subscriber (`pace`) | Task 5 shows plant's visual subscriptions under 2 records per delivery while delivered to faster than the frame rate |
| Linger on the publisher | Task 5's split shows `publish` and `result` messages are a large share on plant or markets |
| Batching the host's `kernel.publish` | Task 5 shows host publishes are a real share |
| Same-topic delivery per worker (a sized idea, not for `0.3.0`) | The per-subscription delivery counters confirm the estimate below, and a later milestone takes it on with an outline |

The "Linger on the publisher" row above is closed (decision 11).

### Idea: one deliver per worker

When several isolates in one worker read the same record, send one `deliver` to the worker instead of one per isolate. Plant's cases: the spectrum topic to stats and health in one data worker, and scalars to the gauges and temps widgets in the widgets pool. The estimate is about 240 of plant's roughly 1,690 bus messages a second, 14%. Check it against the per-subscription delivery counters before an outline is written. Under decision 13 it also has to move CPU or something users see.

### Sketch: `pace`

A subscribe option, `pace: 'frame' | { maxWaitMs: number }`, `@experimental`, in `useTopic` too. It sets that subscription's window instead of the kernel's: `'frame'` waits for the subscriber's next frame, `maxWaitMs` sets the window in ms. An idle subscription still gets its first record at once. It's in the isolate seam, so it ships only in a minor (ADR 0019), and the bus port carries it on `subscribe`. Nothing new is needed on `deliver`, which already carries a list.

## Out of scope

- Pacing for watcher views (decision 10).
- Batching held publishes after a bus restart (decision 10).
- A window per member of a consumer group (decision 10).
- The shared-memory engine ([M5](m5-shared-memory-engine.md), `0.4.0`), which is compared against this design on the same benches.

## Risks

- **The 4 ms clamp:** the window on a busy stream is about 4 ms, not 1 ms (decision 2). Unit tests in Node have no clamp, so they inject timers instead of using real 1 ms timeouts; only the browser test in task 1 shows the real gap.
- **Hidden tabs:** if an engine throttles the bus worker's timers in a hidden page, a slow, busy stream could wait up to about 1 s. Decision 9 turns adaptive delivery off in that case; the commit timer (100 ms) already has the same exposure.
- **The spike's pre-boot limit:** the spike (`packages/bus/src/server/server.ts` on `spike/m5b-ab`) rejects every record of a `publishes` if the batch would take the buffer before boot over its limit. ADR 0028 counts each record as one, so the build accepts records up to the limit and rejects the rest, one by one, as separate publishes would be. Task 2 tests it.
- **Plant may barely move:** plant's feeds already batch their samples and publish once per task, so the gap between records on one subscription is likely longer than the window, and much of what's left is one record delivered to several isolates, each on its own port ([plant CPU investigation](../investigations/plant-cpu.md)). Task 5 shows how much; decisions 3 and 4 say what comes next.
- **Behaviour users can see:** records reach handlers grouped, and a user test that reads a record right after `publish` with no wait can break. The changelog says so (task 4).

## Hidden-tab check

The maintainer ran `bench/hidden-tab` by hand on 2026-12-06, on `main` after M10, with the tab hidden for 30 to 50 seconds. Decision 9's condition (the bus worker's timers clamped in a hidden page) didn't hold, so adaptive delivery stays on while hidden.

| Browser | Hidden for | Published/s before to hidden | Longest arrival gap | Longest publish to arrival | Arrived over 100 ms late |
| --- | --- | --- | --- | --- | --- |
| Chrome (Windows) | 34.5 s | 100 to 100 | 12 ms | 1 ms | 0 of 3,453 |
| Firefox (Windows) | 33.6 s | 97 to 97 | 18 ms | 3 ms | 0 of 3,244 |
| Safari (macOS) | 50.3 s | 85 to 13 | 145 ms | 52 ms | 0 of 653 |

No browser held deliveries back beyond about 50 ms. Safari slows a background tab's worker timers (the publisher fell to 13 a second). That slows an app's isolates in general, not the bus: it delivered every record within 52 ms.
