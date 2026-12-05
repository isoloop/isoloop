# Bus pacing on plant and markets (M10 task 5)

[M10 Bus pacing](../../docs/plans/m10-bus-pacing.md) task 5 measures what adaptive delivery and publish batching change in two real apps from `isoloop/web`: plant at 5 kHz and markets at size normal, both in the `isoloop:matched` placement. The same `isoloop/web` commit is built twice:

- **Before:** the apps as pinned there (`@isoloop/*` from npm).
- **After:** the same commit with every `@isoloop/*` package overridden to a pack of the isoloop checkout under test (`pnpm pack`, then `overrides:` in the copy's `pnpm-workspace.yaml`). Nothing is published to npm, and the web copy is thrown away after the run.

## What a round measures

Each round runs both builds, in alternating order (before then after in odd rounds, after then before in even ones). For each build:

| Step | What | Engines |
| --- | --- | --- |
| Plant comparison | `compare:pairs --extra isoloop:matched --rates 5 --rounds 1 --hold 0`: CPU, main-thread CPU, typing (input to paint), late frames, frame time, first data, recovery | Chromium, Firefox, WebKit (CPU on Chromium only) |
| Markets comparison | the same with `--sizes normal` | Chromium, Firefox (markets has no WebKit project) |
| Probe ([`probe.ts`](probe.ts)) | 15 s after first data, every `bus:metrics` for 10 s: records appended, and on builds that have them, bus port messages by type per port and deliveries and records per delivery per subscription. On Chromium, a 10 s trace counts the renderer's port messages (`MessagePort::Accept`), the count [plant-cpu](../../docs/investigations/plant-cpu.md) used, which both builds have | Chromium, Firefox, WebKit |

A step that fails runs once more; if it fails again it's recorded in `results/failures.txt` and the round goes on.

What the bus's own counts cover: `deliver`, `publish`, `publishes`, `result` and `results` on the bus ports. `commits`, DOM batches and the host's worker channels aren't in them; the Chromium trace count has every port message.

## Running it

On bench machine 1, from a copy of isoloop at the commit under test (git archive + scp, as for [the gate](../README.md#running-it)), on the maintainer's word:

```sh
WEB_SHA=<isoloop/web commit> bench/pacing/server-run.sh      # ROUNDS=5 by default
node bench/pacing/summary.ts ~/bench/m10/results > summary.md
```

[`server-run.sh`](server-run.sh) works in `~/bench/m10/`, takes `~/bench/.lock`, builds with the network before bench mode, and measures in the plant comparison's image with `--network none`, 4 pinned cores (`--cpuset-cpus=2,4,6,8`) and bench mode on. [`run.sh`](run.sh) is the part that runs in the container. One round takes about 10–15 minutes.

The prediction written before the first run is [PREDICTION.md](PREDICTION.md).
