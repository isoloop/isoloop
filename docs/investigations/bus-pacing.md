# Investigation: bus pacing on plant and markets

- **Date:** 2026-12-05
- **Plan:** [M10 Bus pacing](../plans/m10-bus-pacing.md), task 5. What it measures is [ADR 0028](../adr/0028-delivery-batching.md) as built in tasks 1–3: adaptive delivery, publish batching and the delivery counter.
- **Question:** with the same widgets and the same load, do plant and markets send fewer port messages, and does anything users see get worse?
- **Answer:** markets sends about half the port messages it did. Plant sends 3% fewer, because almost nothing in plant arrives fast enough to group. Neither app got slower or less smooth beyond the spread between rounds, on any engine. The [prediction](../../bench/pacing/PREDICTION.md), written before the run, held on every point.

## Findings

Bench machine 1 (x64 CPU, 4 cores capped at 2.0 GHz, bench mode, the browsers of Playwright 1.65.0's image). Five rounds, the two builds alternating in each round. Medians, with the lowest and highest round in brackets. Both apps run `isoloop:matched`: plant at 5 kHz, markets at size normal.

**Port messages a second, all of the renderer's (Chromium trace, `MessagePort::Accept`):**

| App | Before | After | Change |
| --- | --- | --- | --- |
| Plant | 2,404 [2,399–2,408] | 2,325 [2,315–2,339] | −3% |
| Markets | 2,650 [2,646–2,661] | 1,377 [1,357–1,383] | −48% |

Both builds carried the same load: plant appends 383–384 records a second to the bus, markets 454–456.

- **Markets halves its port messages.** Its replay publishes several records in one go, which now travel as one `publishes` (121 a second, against 37 single `publish`es). Its price topic is delivered to about 114 times a second per subscriber, and those deliveries now carry 1.40 records each. Across its widgets, a delivery carries 1.75 to 1.84 records, depending on the engine.
- **Plant barely moves.** Its feeds already gather samples into records before publishing, so the busiest subscription gets 20 records a second, one every 50 ms. A 1 ms window (about 4 ms on a busy stream) almost never holds two of them: every widget delivery carries 1.00 records on all three engines. Which messages make up the 3% that went can't be told: the "before" build has no counts by type. The "after" build has 40 `publishes` a second, from feeds that publish more than one record at a time, where every message was a single `publish` before.
- **Nothing users see got worse.** CPU, main-thread CPU, typing (input to paint), late frames, frame time, first data and recovery after a block all stay within the spread between rounds, in both apps and on every engine. The tables are below.
- **Markets' CPU on Chromium may have dropped a little:** 96.0% to 92.1% across all renderer threads, and 15.2% to 13.1% on the main thread. Those ranges overlap, so five rounds can't tell it from noise.

### Plant's port messages, by type

The bus's own counts (task 3) exist only on the "after" build. A second, on Chromium; Firefox and WebKit are within 1% of these.

| Messages | A second | Share of the bus's port messages |
| --- | --- | --- |
| `deliver` | 1,001 [999–1,001] | 59% |
| `publish` | 303 [303–304] | 18% |
| `result` | 303 [303–304] | 18% |
| `publishes` | 40 [40–40] | 2% |
| `results` | 40 [40–40] | 2% |
| On host ports (`kernel.subscribe`), all types | 20 [20–20] | 1% |

These five types add up to about 1,690 a second. The other ~640 of the 2,325 the trace counts are `commits`, DOM batches and the host's channels to the workers, which the bus doesn't count.

## The deferred decisions

M10 left three candidates out, each with a condition for coming back. Measured against them:

- **Per-subscription `pace` (decision 3) stays out.** Its trigger is a plant widget subscription delivered to more than 60 times a second with fewer than 2 records per delivery. No plant subscription is delivered to more than 20 times a second. In markets, two widget subscriptions meet the same condition (`price` and `sparklines` on `prices.v1`, about 114 a second at 1.40 records each), but the trigger was written for plant, so this is reported, not acted on.
- **Publisher linger (decision 4) is closed, not built (2026-12-06).** A `publish` and its `result` are 36% of plant's bus port messages, about 600 a second, and they come from feeds that publish one record per task, which publish batching can't group. The messages are real, but no window short enough to be acceptable reaches them: plant's publishers send at most once per 25 to 50 ms (feeds at `setInterval(tick, 25)`, a vibration chunk per 50 ms, a scalars row per 200 ms, fft about every 51 ms, stats, health, fleet and timings once a second). A window of 1 to 4 ms never holds a second publish, so the predicted change is about −0.2% of these messages, against a bar of at least 50%. Halving them would need a window of about 110 to 150 ms, 7 to 9 frames of delay. See [decision 11](../plans/m10-bus-pacing.md).
- **Batching the host's `kernel.publish` (decision 5) stays out.** Host ports carry 1% of the bus's port messages in plant and 1–2% in markets.

## Plant, the app figures

`compare:pairs`, five rounds per build. CPU is Chromium only.

| Figure | Chromium, before | Chromium, after | Firefox, before | Firefox, after | WebKit, before | WebKit, after |
| --- | --- | --- | --- | --- | --- | --- |
| CPU, all renderer threads | 113.1% [110.1–116.8] | 114.5% [112.4–121.8] | – | – | – | – |
| Main-thread CPU | 25.1% [24.5–25.9] | 25.1% [24.3–25.9] | – | – | – | – |
| Typing, input to paint (ms) | 34 [26–49] | 40 [31–49] | 114 [80–133] | 110 [88–130] | 247 [157–261] | 241 [233–283] |
| Late frames (of ~600) | 0 [0–0] | 0 [0–0] | 2 [1–3] | 1 [0–4] | 168 [160–173] | 160 [152–168] |
| Frame time p95 (ms) | 16.7 | 16.8 | 17.1 | 17.1 | 80 [73–103] | 81 [73–94] |
| First data (ms) | 575 [535–704] | 629 [572–671] | 1,385 [1,186–1,556] | 1,383 [1,299–1,412] | 966 [934–1,834] | 988 [979–1,085] |
| Recovery after a 3 s block (ms) | 2,855 [2,818–3,026] | 2,862 [2,794–2,901] | 4,261 [3,430–4,567] | 4,257 [3,430–4,522] | 3,434 [3,350–3,692] | 3,571 [3,470–4,083] |

## Markets, the app figures

`compare:pairs`, five rounds per build. Markets has no WebKit comparison; CPU is Chromium only.

| Figure | Chromium, before | Chromium, after | Firefox, before | Firefox, after |
| --- | --- | --- | --- | --- |
| CPU, all renderer threads | 96.0% [91.1–109.1] | 92.1% [89.8–105.2] | – | – |
| Main-thread CPU | 15.2% [12.2–22.1] | 13.1% [12.9–20.3] | – | – |
| Typing, input to paint (ms) | 40 [18–42] | 41 [34–41] | 85 [79–92] | 81 [74–87] |
| Late frames (of ~600) | 0 [0–0] | 0 [0–0] | 0 [0–0] | 0 [0–0] |
| Frame time p95 (ms) | 16.7 | 16.7 | 17.1 | 17.1 |
| First data (ms) | 429 [425–449] | 443 [420–447] | 1,137 [1,088–1,139] | 1,098 [1,044–1,156] |
| Recovery after a 3 s block (ms) | 3,088 [3,076–3,096] | 3,073 [3,073–3,082] | 3,105 [3,091–3,112] | 3,095 [3,091–3,100] |

## Method

- **Builds:** `isoloop/web` at `9943c86`, built twice. "Before" is the apps as pinned there (`@isoloop/*` `0.2.0` from npm). "After" is the same commit with every `@isoloop/*` package overridden to a `pnpm pack` of `isoloop/isoloop` at `f2a4626`, whose libraries are `7b5d631` (M10 tasks 1–4). Nothing was published.
- **Each round:** both builds, before then after in odd rounds and after then before in even ones. Per build: plant's and markets' `compare:pairs --extra isoloop:matched --rounds 1 --hold 0`, then [`bench/pacing/probe.ts`](../../bench/pacing/probe.ts), which reads every `bus:metrics` for 10 s, 15 s after first data, and on Chromium counts the renderer's port messages from a 10 s trace, as the [plant CPU investigation](plant-cpu.md) did.
- **The run:** [`bench/pacing/server-run.sh`](../../bench/pacing/server-run.sh) (#593): `--cpuset-cpus=2,4,6,8`, `--network none` while measuring, bench mode from 19:39 to 20:42 UTC (1 h 3 min). No step failed.
- **What the counts cover:** the Chromium trace has every port message the renderer receives, on both builds. The bus's counts by type have only `deliver`, `publish`, `publishes`, `result` and `results` on the bus ports, and only on the "after" build.

## Caveats

- **Typing is the app's own input-to-paint figure,** five keystrokes into a filter, not the `bench/click-to-paint` bench. That bench is in the [M13 gate](../plans/m13-benchmark-gate.md), and the [delivery batching investigation](delivery-batching.md) found it unchanged by both changes.
- **CPU and the trace count are Chromium only.** Firefox and WebKit report the bus's counts and the app figures.
- **The containers have no GPU,** so canvases are drawn on the CPU in both builds, as in plant-cpu.
- **Hidden tabs weren't measured;** the pages are visible throughout.
- **Five rounds** separate the port-message changes cleanly (their ranges don't touch), but not a CPU change of a few points.
