# M13: Benchmark gate

**Goal:** performance figures that compare from one release to the next, and a regression that fails the gate, so the bus work in `0.3.0` and `0.4.0` is judged against a fixed baseline.

**Done when:** the gate runs on bench machine 1 on request against a PR, posts a pass or fail on Isoloop's own budgets to that PR with the native ratios reported next to them, and has a recorded baseline on `0.2.0`.

**Depends on:** `0.2.0`. Runs after it ships, alongside [M14 Big-file split](m14-big-file-split.md) and [M11 Pure kernel core](m11-pure-kernel-core.md), and blocks `0.3.0`: [M5b Delivery batching](m5b-delivery-batching.md)'s spike starts once the gate runner, its budgets and the `0.2.0` baseline are merged (tasks 2–4 below). Also part of the [1.0 done-when](roadmap.md#towards-10).

Added 2026-11-20 as a note; given an id on 2026-11-24; grilled on 2026-12-04.

## What

- **Why:** results recorded on phones don't hold over time. A phone that's mid-range today is low-end in a year, so those figures can't be compared from one release to the next, and they can't gate one. The `bench` job on GitHub's runners can't gate either: those machines change from run to run.
- **Built from what exists, not a new bench:** this repo's `bench/` suite (throughput, click-to-paint, memory, codec, pools), run on bench machine 1 with its cores pinned at a fixed clock and the browsers fixed in a container image.
- **[M5b Delivery batching](m5b-delivery-batching.md)'s figures come from it:** M5b extends `bench/throughput` to 10, 50 and 100 subscribers, and the gate runs that bench.
- **Phones** become spot checks, described by class and platform ([`docs/writing.md`](../writing.md)), never the basis of a claim that has to last.

## Decisions (2026-12-04, grilled; maintainer, yes to all)

1. **M5b starts on the runner, not on the CI wiring.** M5b Delivery batching's spike measures with the gate runner on bench machine 1 once tasks 2–4 merge. The PR posting (task 5) is built beside the spike.
2. **Runs happen on request.** Bench mode pauses the server's other containers and fixes the clock, so nothing starts a run on its own: no poller, no webhook, no nightly. The maintainer asks for a run ("run the gate on #NNN"); a fork copies the code to bench machine 1 (`git archive` and scp), switches bench mode on with a trap that switches it off, takes `~/bench/.lock`, runs, and copies the results back.
3. **Results go back through `gh` on the dev machine.** The fork posts a `bench-gate` commit status and a comment on the PR. The bench server keeps holding no GitHub credentials; there is no results repo and no GitHub App.
4. **When it runs:** on PRs that touch the bus, the kernel or the render path (the PR says so, and the maintainer decides), on M5b's prototypes, and before each minor release next to jsbench and plant-bench. The `bench` job on GitHub's runners stays on every PR, report only.
5. **The gated benches:** the `bench/` set CI already runs (throughput, click-to-paint, memory, codec, pools) on Chromium, Firefox and WebKit, within 45 minutes a run. plant-bench and jsbench stay per-minor release runs, by hand, reported only; they aren't part of the gate.
6. **What fails:** a regression against the baseline. Each [design §9](../design/system-design.md#9-performance-budgets) budget is shown as met or not met and fails nothing until a release first meets it; from then on it's a floor that fails. (The throughput budget of ≥ 50k records/s isn't met today, which is what M5b looks into.)
7. **Noise:** 5 interleaved rounds per bench, the median used. A metric fails when its median is worse than the baseline by more than 10% or by more than twice the baseline's spread between rounds, whichever is larger. A failed run is rerun once before it's posted. The 10% is checked against the spread the first baseline shows and widened if that spread needs it.
8. **Gated metrics:** throughput (records/s delivered), click-to-paint p95 overhead per engine, idle memory per isolate, and pools memory and start-up. Codec is reported only, since it mostly measures third-party libraries.
9. **Baselines:** the first is the gate run at `v0.2.0`. A PR that changes a gated bench re-records that bench's baseline on `v0.2.0` (the new bench code against the `0.2.0` packages) in the same PR. After each minor release the baseline moves to that release. Each baseline file records the bench code's commit, the Playwright version and the device class, in `bench/baselines/<version>.json`.
10. **Device class:** one for now, the base profile: 4 pinned cores (`--cpuset-cpus=2,4,6,8`) at 2.0 GHz in bench mode. jsbench's two-core and quota profiles are added later as named classes if M5b or M10 needs them. The browsers come from the official Playwright image at the exact version in the lockfile; a Playwright bump re-records the baseline in the same PR.
11. **Run safety:** dependencies install in one container step; the bench then runs with `--network none` and no token mounted, on the PR's exact head SHA, which the comment records.
12. **How results read:** plain ops/s (or ms, or MB) first, then the budget, the change against the baseline, and the native ratio last. The ratio is reported, never asserted. Neutral wording, whichever way a figure goes.
13. **Accepting a regression:** the maintainer accepts it in the same place they ask for runs, the session that runs the gate, naming the metric and the reason; the session sets the status to green and the comment records "accepted by the maintainer: <reason>", so the PR keeps the reason. The PR's figures don't become a baseline; baselines move only at releases.
14. **Docs:** `bench/README.md` (how a run starts, how to read the comment, a run by hand on bench machine 1, re-recording a baseline) and a two-line pointer in `CONTRIBUTING.md`. Nothing on the public docs site.
15. **No ADR:** the trigger no longer touches CI security, so these decisions live here and in the [history](history.md).
16. **A crash fails the gate:** a gated bench that crashes in any round fails the gate, shown as crashed in round N, apart from regressions. (Added 2026-12-04, Q18.)
17. **Budgets met at 0.2.0 become floors:** each §9 budget the `0.2.0` baseline meets is marked met and fails the gate from then on. (Added 2026-12-04, Q21.)
18. **A minimum absolute change:** a gated metric may set a minimum change below which it never fails, 2 ms for click-to-paint, since that bench measures whole milliseconds and WebKit's overhead is 0–1 ms. (Added 2026-12-04, Q22.)

## Tasks

| # | Task | Built by | Status |
| --- | --- | --- | --- |
| 1 | This plan, the history entry, and the roadmap, plans index and M5b wording | the session that ran the grill; maintainer review on the PR | #574 |
| 2 | Gate runner `bench/gate/`: the gated benches in the pinned Playwright image, 5 rounds, median and spread, JSON out; `server-run.sh` with bench mode, the trap, the lock and `--network none` | fork | #575 |
| 3 | Budgets and compare: `bench/gate/budgets.json`, the baseline comparison, pass or fail, the comment's markdown | Sonnet agent | #576 |
| 4 | Baseline on `v0.2.0`, recorded on bench machine 1 | fork (bench run) | #579 |
| 5 | Post script: the `bench-gate` status and the PR comment through `gh` | Sonnet agent | #578 |
| 6 | Docs: `bench/README.md` and the `CONTRIBUTING.md` pointer | Sonnet agent | Not started |
| 7 | First gate run on a real PR | fork | Not started |

M5b Delivery batching can start once tasks 2–4 merge.
