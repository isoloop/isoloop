# Host bench

What the kernel costs on the main thread, in operations per second. It's for comparing two versions of `@isoloop/host`, for example before and after a refactor. Report only: it has no threshold, and neither CI nor the [benchmark gate](../README.md#the-gate) runs it.

## What it measures

| Figure | One operation |
| --- | --- |
| `subscribe: records delivered to the host` | A record an isolate published, handled by a `kernel.subscribe` callback. |
| `request: answered by an isolate` | A `kernel.request` and its reply, 100 at a time. |
| `respond: requests handled by the host` | An isolate's `bus.request` handled by `kernel.respond`, 100 at a time. |
| `spawn, to ready` | `kernel.spawn` until `isolate:ready`, one isolate at a time. |
| `restart, to ready` | `kernel.restart` until `isolate:ready`, one at a time. |
| `wake, to ready` | `kernel.resume` of a suspended isolate until `isolate:ready`, one at a time. |
| `resume calls, no free place` | A `kernel.resume` call on one of 50 suspended isolates, while the only place to start in is taken (`maxConcurrentWakes: 1`). |
| `queued wakes, one place` | One of those 50 isolates woken from the queue, once the place is free. |
| `50 ms check, 100 isolates` | One pass of the check the kernel makes every 50 ms, over 100 isolates in 4 pools. |
| `publish, no bus: waiting` | A `kernel.publish` call while the bus worker is down, among the first 900. The kernel lets 1,000 calls wait. |
| `publish, no bus: refused` | The same call past those 1,000, which rejects with `bus_unavailable`. |

## How

- **The page** (`app/`) uses only the public API of `@isoloop/host`, so it runs unchanged on any version. For the 50 ms check, which has no API, it notes the timer `createKernel` sets and calls its function in a loop. It fails if there isn't exactly one timer of 50 ms.
- **A round** runs each case once, on a fresh page with a kernel of its own, and starts one case later than the round before. The figure is the median over the rounds, printed with the lowest and the highest.
- **The start-up figures** are mostly the browser starting a worker, so a change in the kernel moves them little.
- **The queued wakes** can't go much past 20 a second with one place: the kernel starts the next one at its 50 ms check.
- **The wakes** start 1.5 s after the isolates fall asleep, once their old workers are gone: the kernel gives those 1 s to stop.
- **The publishes with no bus** are timed over 20 outages, each with a kernel of its own, since only 1,000 calls can wait in one.
- **A case that fails,** because it throws, its page crashes, it takes longer than 90 s (`BENCH_CASE_MS`) or an isolate or the bus crashes in it, gives no figure for that round, and the next case gets a new page. The other figures are still written, the printed line says how many rounds a figure has, the file lists the failure under `failed`, and the run fails at the end.
- **It's built from the packages' source**, minified, in production mode.

## Running it

```sh
pnpm bench:host                             # Chromium, 5 rounds
BENCH_ENGINES=all pnpm bench:host           # Firefox and WebKit too
BENCH_ROUNDS=1 pnpm bench:host              # a smoke run
BENCH_VARIANT=before pnpm bench:host        # names the result file
```

Results go to `bench-results/host-<variant>-<engine>.json`, with the commit, the start time and the number of rounds asked for (`roundsAsked`). A run replaces the files of its engines before it measures anything and writes them again after every round. Only a run that got through all its rounds without a failed case sets `finished` to `true`: don't compare a file that says `false`. The file is written by a reporter in the config, so a run with `--reporter` stops with an error.

To compare two versions, run both on the same machine, one after the other, with the same bench code and the same dependencies: put this folder's commit in both checkouts. A local run shows whether a change moves something. Figures for a PR or the site come from bench machine 1, where `server-run.sh` runs it in the gate's image, on the gate's pinned cores and with no network. As with the gate, the maintainer asks for each run:

```sh
BENCH_COMMIT=<sha> BENCH_VARIANT=before bench/host/server-run.sh
```
