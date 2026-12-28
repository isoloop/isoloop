# Benches and the benchmark gate

How the benches in this folder run, and how the benchmark gate uses some of them to compare one release with the next. It's for people working on Isoloop.

## What's in `bench/`

| Folder | What it measures | Command |
| --- | --- | --- |
| `bundle-size` | What each import adds to an app, checked against `budgets.json`. See its [README](bundle-size/README.md). | `pnpm bench:bundle` |
| `busy` | What the busy-time wrapping costs an app that doesn't use `@isoloop/balancer`. | `pnpm bench:busy` |
| `click-to-paint` | Click-to-paint latency of an isolate against the same counter on the main thread, in three engines. | `pnpm bench:click-to-paint` |
| `codec` | Our codec against MessagePack, CBOR and JSON, in Node and in three engines. | `pnpm bench:codec` |
| `freeze` | What the pool freeze costs ordinary code. | `pnpm bench` |
| `gate` | The benchmark gate: runner, budgets, baseline comparison and report. | see below |
| `host` | The kernel's own work on the main thread: requests, responses and records, starting, restarting and waking isolates, its 50 ms check, and calls that have to wait. Report only, and not part of the gate or of CI. See its [README](host/README.md). | `pnpm bench:host` |
| `memory-ladder` | A bare page for the plant memory investigation. See its [README](memory-ladder/README.md). | by hand |
| `hidden-tab` | A page for checking by hand whether a hidden tab slows bus delivery. See its [README](hidden-tab/README.md). | `pnpm hidden-tab` |
| `memory-per-isolate` | Memory of an idle isolate (vanilla, Preact, React), in Chromium. | `pnpm bench:memory` |
| `pacing` | M10 Bus pacing: plant and markets from `isoloop/web`, as pinned and linked to this checkout, on bench machine 1. See its [README](pacing/README.md). | `bench/pacing/server-run.sh`, by hand |
| `pools` | Memory and start-up of 20 headless isolates, as own workers or as one pool, in three engines. See its [README](pools/README.md). | `pnpm bench:pools` |
| `throughput` | Bus throughput with one publisher and 10 subscribers, in three engines, plus the [M5b matrix](#the-throughput-matrix-m5b) with `BENCH_MATRIX=1`; also the engine and watcher micro-benches. | `pnpm bench:throughput`, `pnpm bench` |
| `visual-pools` | Widgets in one worker against own workers. See its [README](visual-pools/README.md). | `pnpm bench:visual-pools` |
| `wake` | Records the bus reads from the log to wake a suspended watcher, with the retained log at 1,000, 10,000 and 100,000 records: a headless sleeper, a keyed sleeper through traffic on other keys, a visual isolate, and the first and next wake after a bus restart. Asserts the counts, reports the time. Node only. | `pnpm bench:wake` |

Every PR runs the `bench` job in `.github/workflows/ci.yml` on GitHub's runners: wake, click-to-paint, throughput, memory, codec and pools. Apart from wake, it's report only. It has no threshold, and its numbers are in the job log and the `bench-results` artifact. Wake asserts records read, a count that is the same on any machine, and fails the job when one is off; its times are reported only. Those machines change from run to run, so its figures can't be compared between runs. The bundle guard (`pnpm bench:bundle`) runs in the `check` job and does fail.

## The gate

The gate is a run of the benches on bench machine 1, with its cores pinned at a fixed clock and the browsers fixed in a container image. Its figures can be compared from one release to the next.

- **Which benches:** throughput, click-to-paint, memory and pools, in the browser engines each one supports (memory is Chromium only). Codec runs once per gate run and is reported only. plant-bench and jsbench aren't part of the gate.
- **The machine:** the base device class, 4 pinned cores (`--cpuset-cpus=2,4,6,8`) at 2.0 GHz, in bench mode. The browsers come from Playwright's official image at the version in `pnpm-workspace.yaml` (`bench/gate/Dockerfile`).
- **Also before a minor release, by hand:** the [hidden-tab check](hidden-tab/README.md) in Chrome, Firefox and Safari, on the maintainer's word. It isn't part of the gate and has no budget.
- **When it runs:** only when the maintainer asks for a run, for example on a PR that touches the bus, the kernel or the render path, and before a minor release. Bench mode pauses the other services on that machine, so nothing starts it on its own: no hook, no schedule.
- **Rounds:** 5 interleaved rounds per bench, each starting one bench later than the one before. The median is the figure, and the spread between rounds is kept.

### What fails it

- **A regression against the baseline.** A gated metric fails when its median is worse than the baseline's by more than the larger of 10% (`regressionThreshold` in `bench/gate/budgets.json`) and twice the baseline's spread between rounds. Which way is worse depends on the metric: lower records per second, higher latency or memory. A metric can also set a minimum change (`minAbsChange` in `budgets.json`, in its own unit) below which it never fails: click-to-paint overhead sets 2 ms, since that bench measures whole milliseconds and WebKit's overhead is 0–1 ms.
- **A budget, once it has been met.** Each budget from [design §9](../docs/design/system-design.md#9-performance-budgets) is shown as met or not met. While its `met` flag in `budgets.json` is `false`, it fails nothing. A budget the `0.2.0` baseline meets is marked `met: true`, and from then on missing it fails. Today that is the three memory budgets (vanilla, Preact, React); the throughput and click-to-paint budgets aren't met yet and fail nothing.
- **Report only:** codec, the throughput variants other than delivered records per second, the click-to-paint figures other than p95 overhead, and the persistent throughput on WebKit (its ephemeral session has no OPFS). They appear in the report and never fail it. The native ratio is reported next to a figure and never asserted.
- **A crash.** A bench with a gated metric that crashes in any round fails the gate, shown as crashed in round N, whatever the other rounds say. `--accept` doesn't cover a crash.
- **A run that can't compare.** A bench that fails in a round is listed in the report, and its metrics miss that round. A metric missing from the current run or from the baseline shows as `missing`. Figures from two machines or two device classes are never compared.

## Running it

### Locally, for a quick check

You need the browsers (`pnpm test:install-browsers`). From the repo root:

```sh
node bench/gate/run.ts                       # 5 rounds, writes gate-results/gate.json
node bench/gate/run.ts --rounds 1            # a smoke run
node bench/gate/run.ts --only throughput,memory --out x.json
node bench/gate/run.ts --no-codec            # skip the codec report
```

`--only` takes a comma-separated list of `throughput`, `click-to-paint`, `memory` and `pools`, and skips codec. The runner calls the `pnpm bench:<name>` scripts, so it measures the benches as they are. `GATE_HEAD_SHA` and `GATE_BENCH_COMMIT` default to git, `GATE_MACHINE` and `GATE_DEVICE_CLASS` to `dev`.

A local run is for finding out whether a change moves something. Its figures come from a machine that isn't quiet and isn't pinned, so they are never posted as a result and never compared with a baseline: `compare.ts` refuses to compare a `dev` run with a baseline from bench machine 1.

### On bench machine 1

`bench/gate/server-run.sh` does a full run there, on the maintainer's word for that run ("run the gate on #NNN"). The steps:

1. Copy the code of the PR's head to the machine with `git archive` and `scp`, and unpack it. The copy has no `.git`, so pass the two commits yourself.
2. Run the script with the environment variables below. Anything after the script name goes to `run.ts`.
3. Copy `gate-results/gate.json` back to the dev machine, and post it from there (see below). The bench machine holds no GitHub credentials.

```sh
GATE_HEAD_SHA=<PR head sha> GATE_BENCH_COMMIT=<last commit touching bench/> \
  bench/gate/server-run.sh
```

- **`GATE_HEAD_SHA`:** the commit measured, the PR's head. The report records it.
- **`GATE_BENCH_COMMIT`:** the last commit that touched `bench/`, so a baseline can tell that the bench code changed. Both default to git in a clone, and are required without `.git`.
- **What the script does:** it takes `~/bench/.lock` so two runs can't overlap and builds the `isoloop-gate` image. It installs dependencies in one container with the network, switches bench mode on, and runs the gate in a second container with `--network none` and no token. A trap switches bench mode off however the run ends. The log is `~/bench/gate.log`.
- **If bench mode is already on,** because the other containers are paused, the script leaves it as it found it, but still switches it off at the end.

Each bench's raw `bench-results/` files are also kept, because the runner clears that folder before the next bench: `gate-results/archive/r<round>/<bench>/` (beside the `--out` file; rounds count from 1). The gate doesn't read them and `gate.json` is the same without them. With `BENCH_MATRIX=1` this is where the matrix files (`bus-matrix-*`, `bus-single-*`, `bus-zod-*`, `bus-matrix-pertask-*`) end up, one copy per round.

The result file is the run's JSON (`bench/gate/result.ts`): every metric with its per-round values, median and spread, the native counterpart where the bench has one, the codec report, and any failed runs.

## The throughput matrix (M5b)

[M5b Delivery batching](../docs/plans/m5b-delivery-batching.md) needs more than the two gated throughput cases. `bench/throughput` has a matrix that runs only with `BENCH_MATRIX=1`. It is reported, never gated: the gate reads `bus-throughput-<durability>-<engine>.json` and nothing else, so the files below don't reach it (`gate.test.ts` checks that).

```sh
BENCH_MATRIX=1 BENCH_ENGINES=all pnpm bench:throughput        # the matrix, in three engines
BENCH_MATRIX=1 BENCH_VARIANT=batch-a pnpm bench:throughput    # Chromium only, labelled
BENCH_MATRIX=1 bench/gate/server-run.sh --only throughput      # on bench machine 1, when the maintainer asks
```

Without `BENCH_MATRIX` the bench runs the two gated cases as before. `BENCH_VARIANT` (default `main`) is written to every report as `variant`, so runs from different branches can be told apart. `server-run.sh` forwards both variables into the gate container when they are set.

| Case | Files in `bench-results/` | What it reports |
| --- | --- | --- |
| Memory topic at 1, 10, 50 and 100 subscribers | `bus-matrix-memory-<n>-<engine>.json` | 1 publisher, 200-byte records, window 500. Records per publisher are `min(20000, 200000 / n)`: 20,000, 20,000, 4,000 and 2,000. `deliveredPerSec`, `publishedPerSec`, delivery latency p50/p95/p99/max, `records`, `subscribers`. |
| One publish per task | `bus-matrix-pertask-<engine>.json` | 1 publisher, 10 subscribers, memory topic, 200-byte records, window 500, 20,000 records. The publisher sends one record per macrotask (a `MessageChannel` tick between publishes), so records reach the bus one at a time, as from an app's event handlers; the other cases send many in one task. Same fields as the cases above, plus `publishShape`. |
| Single record | `bus-single-<engine>.json` | 1 publisher, 1 idle subscriber, memory topic. One record, wait for its delivery, 50 ms gap, 200 times. Publish-to-delivery latency p50/p95/p99/max in ms: what a record costs when nothing else is in flight. |
| Zod schema | `bus-zod-<engine>.json` | 10 subscribers, memory topic, 20,000 records, contracts with a real Zod schema instead of the hand-built validator. `deliveredPerSec` and `busReadyMs`, the time to a ready bus including loading Zod and the contracts. |

The persistent topic at 10 subscribers is the gated case and isn't repeated here. All three engines run 100 subscriber workers.

The Zod case imports Zod by URL, because a contracts module that comes from a blob can't resolve a bare `zod`. The e2e harness (`e2e/harness`) emits Zod as one standalone file, `zod.js`, next to its page and exposes the URL as `window.harness.zodUrl`.

## Comparing and reading the result

Compare a run with a baseline, then render the verdict:

```sh
node bench/gate/compare.ts bench/baselines/<version>.json gate-results/gate.json --out verdict.json
node bench/gate/report.ts verdict.json
```

`compare.ts` takes the baseline and the current run, in that order.

- **`--out <file>`:** write the verdict there instead of to stdout.
- **`--baseline-version <v>`:** the version shown in the report. It defaults to the baseline's file name.
- **`--budgets <file>`:** another budgets file (default `bench/gate/budgets.json`).
- **`--accept "<metric>: <reason>"`:** see below. It can be repeated.
- **Exit code:** 0 on pass, 1 on fail (a regression, or a crash), 2 when the two files can't be compared (wrong schema, different machine or device class, bad arguments).

`report.ts` prints the PR comment as markdown. It leads with the findings: failed metrics and why, accepted regressions with their reasons, budgets not met, metrics in only one run, failed bench runs, and whether the bench code differs from the baseline's. Then one table of the gated metrics: figure, budget, change against the baseline, and the native ratio last. Report-only figures, the codec output and the per-round values are folded under it.

A metric's status is one of:

| Status | Meaning |
| --- | --- |
| `pass` | Gated, and within its allowance. |
| `fail` | Gated, and worse than the allowance, or a met budget is missed. |
| `accepted` | It would fail, and the maintainer accepted it with a reason. |
| `report-only` | Not gated. Shown, never failing. |
| `missing` | In only one of the two runs. |

### Posting to the PR

`bench/gate/post.ts` runs on the dev machine, where `gh` is signed in. It compares the run with the baseline, sets the `bench-gate` commit status on the PR's head and posts the report as a comment. A later post edits the same comment.

```sh
node bench/gate/post.ts --pr <number> --baseline bench/baselines/0.2.0.json --current gate-results/gate.json
```

- **`--rerun <gate.json>`:** the second run. A failing run is rerun once before it's posted, so a failing verdict without `--rerun` posts nothing. With `--rerun`, the second run's verdict is the one posted, and the comment says it's a second run. If the first run passed, `--rerun` is ignored.
- **`--accept "<metric>: <reason>"`:** as for `compare.ts`.
- **`--dry-run`:** print the status and the comment, post nothing.
- **`--budgets <file>`:** another budgets file.
- **Exit code:** 0 posted (or printed), 2 bad input or a failed `gh` call, 3 the verdict fails and needs the rerun first, 4 the PR's head isn't the SHA that was measured (nothing is posted).

### Accepting a regression

The maintainer accepts a regression by naming the metric and the reason. `compare.ts` or `post.ts` is then run again with `--accept "<metric>: <reason>"`. The metric is an id such as `throughput.memory.deliveredPerSec` (every engine) or `id@engine` (one engine). The status becomes `accepted` and the report records "accepted by the maintainer: <reason>". An `--accept` that matches no failing metric is listed in the report as unused. Accepting doesn't change the baseline: baselines move only as described next.

## Baselines

A baseline is the JSON of a gate run on bench machine 1, kept at `bench/baselines/<version>.json`. It records the bench code's commit, the Playwright version and the device class. `bench/baselines/0.2.0.json` is the gate run at `v0.2.0`.

- **A change to a gated bench** re-records that bench's baseline on the same version, in the same PR: the new bench code against that version's packages.
- **A minor release** moves the baseline to that release.
- **A Playwright bump** re-records the baseline in the same PR, since the browsers change with it.

Patch releases don't move the baseline.
