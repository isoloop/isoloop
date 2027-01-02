# M11: Pure kernel core

## Why and where

When this milestone was planned, `packages/host/src/kernel/kernel.ts` had about 1,610 lines, leaving out blank lines and comments, 1,230 of them in one function, `createKernel`. `packages/host/src/bus/controller.ts` had about 900, with 730 in `createBusController`. Almost everything the host decides happened inside these two functions, next to the workers, ports and timers it acts on. So a rule such as "which sleeping isolate starts next" could only be tested in a browser, with real workers, and a change to it was hard to review. When 38 small faulty edits were made to these files, 22 that change behaviour passed every test that was run.

[ADR 0032](../adr/0032-size-and-complexity-limits.md) sets limits that both files were over. [M14 Big-file split](m14-big-file-split.md) split the large files outside `@isoloop/host` and left these two, and the controller's long test file, to this milestone.

Later milestones build on the result. [M17 Sandboxed isolates](m17-sandboxed-isolates.md) changes worker start-up and pools, [M12 Tauri](m12-tauri.md) puts a second shell around the kernel, and [M16 Native runtimes](m16-native-runtimes.md) needs restarts and replay that match the kernel's.

It comes after M14 Big-file split and before M17 Sandboxed isolates and M12 Tauri. App developers get no new feature from it, and each host page grows by a few KB ([The size ceiling](#the-size-ceiling)).

**Status:** Done (2027-01-02). Tasks 0a to 9 and the release round are done, and M11 merged into `main` with a merge commit, [#881](https://github.com/isoloop/isoloop/pull/881). Everything in [the table of decisions](#the-decisions-and-their-modules) is in its module, and `kernel.ts` and `bus/controller.ts` are within the file length limit. The benchmark gate: it passes on the branch's head, 2e32b793, against the `0.2.0` baseline, and no figure fails when compared with `main` by the same rules.

## Goal

The decisions in `kernel.ts` and `bus/controller.ts` live in pure modules inside `@isoloop/host`, tested without workers, and both files are split along them. Bus recovery and the wake queue become step functions, `step(state, input) → [state, effects]`, as `supervisor/machine.ts` is today. The other decisions become plain functions. A thin shell owns the workers, ports, timers and the DOM, and carries the effects out. The router and the balancer don't change.

Apart from the two differences below, nothing a page or an isolate can observe changes, odd cases included: the order of events, which calls reject and with what, and what happens when a listener calls back into the kernel. The comparison is with `main` as last merged into the branch, so a fix that arrives from `main` counts as `main`'s behaviour.

**Two accepted differences,** both from task 5 and both in the changelog entry of #865:

- **Safe mode** counts a bus crash within 2 s of `ready`. The 2 s are now measured when the crash is noticed. Before, they were measured after the `abort` listeners had run, so a listener that blocks the page across that boundary could change the outcome.
- **A bus restart cut short.** A value that can't be copied, such as an isolate's `grants`, can throw in the middle of a restart. If that bus then reports a contracts error, every `drop` or read that waited for that bus now rejects with "The bus restarted before answering", no longer with the contracts error's message, and ahead of the other waiting calls. The code is `bus_unavailable` either way.

**Done when:**

- Each decision in [the table](#the-decisions-and-their-modules) lives in the module named there, with a test file beside it that runs in Node.
- Those modules use no worker, port, timer, clock or DOM. A type check without browser types shows it for everything it can see. A search for `Date`, `Math.random` and `globalThis`, which it can't, finds nothing in them. The search is part of each task's verification and of the release round.
- `kernel.ts`, `bus/controller.ts` and `bus/controller-respond.test.ts` are split and within the file-length limit of ADR 0032. For `packages/host`, no total over a limit is higher than at the start, and neither is the largest figure. Everything still listed has a reason that no longer points at this milestone ([What stays listed](#what-stays-listed)).
- The tests written before the split (tasks 1a to 1c) pass on the split code with their assertions untouched, and so do the existing ones. In the release round, the faulty edits are written again for the final code, and each fails a test, apart from any that a task PR set aside with its reason.
- In the release round, the host tests pass in Firefox, one file at a time. They also run there with longer waits, all files in parallel and two runs at once, five times (ten runs), on a machine running nothing but those two runs, to look for order and timing faults: any failure is traced to a cause that was there before the split, and a pass there is not evidence.
- The API check, fixed first (task 0b), reports no change between `main` and the milestone branch.
- Every bundle is within its budget. Each of the three host pages is at most 6,656 B larger, minified, than the same page at the `main` commit last merged into the branch ([The size ceiling](#the-size-ceiling)).
- The benchmark gate has passed. Its figures and the host bench's are reported for the `main` commit last merged into the branch and for the branch's head.
- The design document, the diagrams, `docs/guide/map.json` and the rules' code paths match the new files, and so do the guides, READMEs, `CONTRIBUTING.md` and the skills where they name the two files. ADRs, plans, posts and investigations keep the paths of their day (ADR 0021, decision 5).
- It ships as a refactor. Its only changeset is the one for the two accepted differences (#865).

**Depends on:** M14 Big-file split (done) and the tasks on `main` below (0a to 0e). Those are merged, and the branch, `milestone/m11-pure-kernel-core`, was cut from 6e880c4f on 2026-12-28.

**Touches:** `packages/host` (restructuring); repo tooling (additive: a test config switch for the engine and longer waits, a Node test project and a type check for the pure modules; figures in `bench/bundle-size/budgets.json` and `scripts/limits/baseline.json`); `docs/diagrams/` (additive: citations, and one test's type import).

This is also the milestone's first call on additive or restructuring, since it was placed in the roadmap before [ADR 0029](../adr/0029-delivery-workflow.md) asked for one.

- **No exports move,** so the packages that import the host aren't listed.
- **The repo tooling entry covers 0c and 0e.** They landed on `main`, and are listed because the milestone's tasks rely on them and add to them.
- **The API check and the host bench** (0b, 0d) also changed repo tooling, on `main` and before the branch was cut. The branch doesn't change them, so they aren't part of this line.
- **The fixes** (0a) are exempt from the parallel-work rule.
- **Overlaps:** M17 Sandboxed isolates changes the same package and waits until this milestone has landed. So does any other milestone whose Touches line names `packages/host`. The library tasks of [M9 Large-file editor](m9-large-file-editor.md), which touched it, are merged; the rest of that milestone is in `isoloop/web`. No other `milestone/*` branch exists.

**No decision record.** Public API, packages and behaviour stay as they are, and the step functions follow a pattern the supervisor already uses. So no ADR number is reserved, and gate 2 is about this plan alone. On the branch, the milestone changes the rules' code paths and nothing else in them. Three PRs on `main` changed decision text, and each was reviewed there: 0b (#817) amended ADR 0021 (decision 5, and the public API row of decision 8's table) with rule `tool.moves-keep-names`, added rule `tool.api-check` and amended `ver.codemod-rule`, with a dated note in ADR 0019 (decision 10). The fix for #814 (#820) added dated notes to ADR 0007 (decision 4) and changed rules `dur.memory-reset` and `dur.resume-committed`. The fix for #812 (#828) added a dated line to ADR 0001 and to rule `iso.wake`.

## Design

### The decisions and their modules

Paths are under `packages/host/src/`.

| Decision | Shape | Module | Task |
| --- | --- | --- | --- |
| Config and manifest checks | functions | `kernel/config-rules.ts` | 2b |
| Which bus worker is live; what is held, sent again and reconnected, and in which order | step | `bus/recovery.ts` | 5 |
| Whether an isolate is idle | functions | `kernel/idle.ts` | 6 |
| Which sleeping isolates start next | step | `kernel/wake-queue.ts` | 6 |
| Whether a host call or a message from an isolate is accepted | functions | `kernel/message-rules.ts` | 7a |
| Whether an isolate may start, waits for its old worker, or restarts | functions | `kernel/lifecycle.ts` | 8a |
| Which pool members crash, sleep or wake together | functions | `kernel/pool-rules.ts` | 8b |

### Rules for the split

- **Effects run at once and in order,** as the supervisor's do today. Nothing is moved to a microtask, because a page can see the order and a listener can call the kernel in the middle of it.
- **Each variable has one owner,** and only its owner writes it. Another part may be given it to read. No context object is shared between modules: the file that puts the parts together may give a part an object of functions, and that part gets only the ones it uses.
- **Records don't go through a step.** `kernel.subscribe` deliveries and isolates' DOM patches are the busiest paths, and they stay direct calls.
- **A pure module takes values only from modules that pass the same type check.** From anywhere else it imports types. Setup that needs the browser, if a config check turns out to include any, stays in the shell.
- **A split isn't a move.** `kernel.ts` and `controller.ts` keep their names, and the code taken out of them goes to new files. So the proof ADR 0021, decision 5 asks of a move, identical `.d.ts` files and JS, isn't asked here: each task shows that the API check reports no change and that every test that ran before still runs. Task 0b's PR amended the decision to say so.
- **A bug found on the way** isn't fixed on the branch. It goes to the maintainer, and a fix goes to `main` first and arrives with a sync (ADR 0029, decision 8).

### The size ceiling

Each of the three host pages in the bundle report (plain, with devtools, with the balancer) may be at most **6,656 B** larger, minified, than the same page at the `main` commit last merged into the branch. A trial of the whole split, at an earlier commit, added up to 5,557 B per page (5,545 B with the balancer) and left some work out. Task 6b was added later, with a trial of its own.

- **Checked by hand.** CI holds a page to its bundle budget, not to the ceiling: a PR may raise a budget, and a raised budget is the new size plus 5% (ADR 0021, decision 7). So each task PR states the growth so far, and its verification and the release round check it against the ceiling.
- **Checked per task.** The growth so far is also compared with the trial's, below. If it's more than 500 B over the running total, the next task doesn't start until the reason is known and the rest still fits under the ceiling.
- **If the work can't stay under it,** the work stops and the maintainer decides.
- **Budgets:** a PR that crosses one raises it and says why (ADR 0021, decision 7). `pnpm bench:bundle --record` rewrites every budget, so the PR restores the ones it doesn't mean to change.
- **The watch chunk** isn't meant to grow and keeps its budget.

| Task | Trial, plain host page | Running total | Measured growth |
| --- | --: | --: | --: |
| 2a | −11 B | −11 B | −2 B |
| 2b | 207 B | 196 B | 166 B |
| 4a | 580 B | 776 B | 752 B |
| 4b | 609 B | 1,385 B | 1,345 B |
| 5 | 1,749 B | 3,134 B | 3,156 B |
| 6 | 1,138 B | 4,272 B | 4,672 B |
| 7a | 306 B | 4,578 B | 5,165 B |
| 7b | −135 B | 4,443 B | 4,600 B |
| 8a | 741 B | 5,184 B | 5,424 B |
| 6b | 143 B | 5,327 B | 5,567 B |
| 8b | 373 B | 5,700 B | 6,071 B |

**Where it ends:** the plain host page is 6,071 B larger, the one with devtools 6,072 B and the one with the balancer 6,063 B, so 584 to 593 B are left under the ceiling. Task 9 changes no shipped code. The growth is 371 B over the trial's total. It was more than 500 B over it once, by 587 B after 7a (#874): #867 and #874 say why tasks 6 and 7a took more than their trial. Task 7b brought it back to 157 B over.

The trial did these steps in another order, so a single figure can come out differently. In 7b, bus calls and inspection add 413 B, and sharing their error messages takes 548 B off.

### What got slower

The figures below that name bench machine 1 are from the base device class, 4 pinned cores at a fixed 2.0 GHz, in headless Chromium 159 with stand-in workers. Ratios are times, so above 1 is slower. The PRs have the full tables. The next paragraph has what the whole split costs.

**The whole split,** measured on 2027-01-02 in the release round, `main` at 5a011127 against the branch at 2e32b793, on the same machine and Chromium version. The host bench ran twice, and two figures were slower both times. `kernel.publish` while no bus runs went from 190,951 and 190,386 calls per second to 154,077 and 147,059, which is 19 to 23% fewer. That fits the queue copy described below, but the bench doesn't show the cause. The 50 ms check with 100 isolates went from 157,493 and 157,741 passes per second to 149,276 and 148,434, which is 5 to 6% fewer, and the cause hasn't been looked into. No other figure shows a clear difference. The full tables, with the benchmark gate's figures, are in #881.

**Queueing while no bus runs (task 5).** Each message that waits for a bus copies the queue, so the time grows with the square of the count. Publishes and requests stop at the limit of 1,000, where the difference is about a millisecond. Drops, reads and connections have no limit: in Node, 10,000 waiting drops took 3 ms before and 54 to 59 ms after, and 40,000 took 17 ms and 2.8 to 4.0 s (#862). A page meets this only with thousands of them waiting for one restart. It was decided on 2026-12-30 to leave it as it is.

**Waking many isolates (task 6).** The wake queue is a value that each wake copies, where the old code changed one list in place. Task 6b left out the copies that change nothing, and this remains. Measured for #876 on bench machine 1, from the sources with no production build. Medians, with 4 starting at once where no limit is named:

| | Isolates | Before task 6 | After 6b | After / before |
| --- | --: | --: | --: | --: |
| 100 spawns while the others wait | 1,000 | 1.7 ms | 1.8 ms | 1.1 |
| 100 spawns while the others wait | 3,000 | 1.7 ms | 2.0 ms | 1.2 |
| A 50 ms check that starts four | 1,000 | 0.36 ms | 0.55 ms | 1.5 |
| A 50 ms check that starts four | 3,000 | 0.75 ms | 1.52 ms | 2.0 |
| One pool woken at once, `maxConcurrentWakes: Infinity` | 1,000 | 30 ms | 41 ms | 1.4 |
| One pool woken at once, `maxConcurrentWakes: Infinity` | 3,000 | 183 ms | 246 ms | 1.3 |
| One pool woken by a bus restart | 1,000 | 39 ms | 55 ms | 1.4 |
| One pool woken by a bus restart | 3,000 | 297 ms | 474 ms | 1.6 |
| No pool, woken by a bus restart | 1,000 | 4.6 ms | 6.6 ms | 1.4 |

- **6b made the first three cases faster.** For isolates that wake a few at a time, the last two, it shows no clear difference.
- **With 3,000 isolates and no pool,** a bus restart shows no clear difference from before task 6.
- **At 100 isolates** every median of the first three cases is within 0.5 ms of the one before.

**Waking a pool of 1,000 at once (task 8b)** takes 1.05 times as long as before that task: the median of 8 rounds on bench machine 1, from 1.02 to 1.09, so above 1 in all of them (#879). A garbage collection that now falls at another moment may be the reason, but that isn't shown. With 3,000 members, two copies of the same code differ as much as the two versions.

**A message from an isolate (task 7a)** costs 1 to 3% more at the median in most cases, measured in pools of 100, 1,000 and 3,000 on bench machine 1 (#874). The ranges of the two versions overlap in every case. Records and requests don't go through this code, and the host bench shows no clear difference for them.

**Smaller differences,** all on bench machine 1:

- **A `kernel.request` that nobody can answer** takes about 3% more with 100 isolates, and no clear difference with 1,000 or 3,000 (#877).
- **`isolates()`** takes 13% more with 100 isolates in their own workers, and **`pools()`** 5% more with one pool of 1,000, each in all 15 pairs of runs. When it's the only call timed on the page, neither difference is there, so they depend on what ran before (#877).
- **A pool's crash and restart** takes 2 to 3% more per member without surfaces. In one pool of 100 with surfaces, a patch and a message for no member take 5% more (#878). These weren't measured against the code before #878 again.
- **Spawning into one pool of 3,000,** timed alone, takes 1% more since #879, in all 12 rounds.

**No longer slower: `spawn` and `kernel.restart`.** Task 8a made them 3 to 4% slower for isolates in their own workers (minified, #878). Task 8b removed the cause, and both are back within 2% of the time before 8a (#879).

**Faster:** a `kernel.request` to the host that is aborted at once takes about 21% less time (#877). Spawning into a pool of 1,000 or 3,000 takes 38% and 12% less with a bus running (#879).

### What stays listed

"Before" is measured at 6e880c4f, where the branch was cut, "expected" is from the same trial, and "now" is measured after the last task. `scripts/limits/baseline.json` had slightly lower figures for three of them at that commit (1,231 and 731 lines, and 24 for `start`), since it allows a listed figure a little room.

| Function | Limit | Before | Expected | Now | Reason |
| --- | --- | --: | --: | --: | --- |
| `createKernel` | 200 lines | 1,253 | 333 | 388 | It makes the kernel's parts, joins them and returns the public object. In the trial, one more cut left it over the limit, at 234, and added 365 B to each page |
| `createBusController` | 200 lines | 746 | 300 | 313 | Its functions share the bus worker, the list of connections and the state of the recovery |
| `createKernel` | complexity 20 | 65 | 23 | 35 | What is left is the config's defaults, and optional parts being set up or left out |
| `start` in `kernel/workers.ts` | complexity 20 | 25 | 24 | 22 | One list of what a worker gets, with a branch per optional part |
| `bindRespond` in `bus/responders.ts` | complexity 20 | 21 | 21 | 21 | Moved as it was from `controller.ts` |

`readConfig`, `validate` and the isolate message handler were expected to stay listed, with a complexity of 40, 23 and 32. They are off the list: tasks 2b and 7a made their checks into functions within the limit. `kernel.ts` has 480 lines and `controller.ts` 342, where the trial had about 390 and 330, and `bus/controller-respond.test.ts` has 524, all within the file length limits.

`step` in `supervisor/machine.ts` (40), one function in `inspect/inspect.ts` (21) and `simulate` in `supervisor/host-lag.test.ts` (23) are also listed, and this milestone didn't touch them.

## Tasks

One PR per row, except 0a, where each bug has a PR of its own.

| # | Task | Where | Site impact |
| --- | --- | --- | --- |
| 0a | **Fixes in the code to be split.** An isolate started again while it shut down to sleep lost its new worker (#813, fixed by #819). A record that arrived as an isolate fell asleep didn't wake it (#812, fixed by #828; the issue stays open for watches of pool members). A `latest` subscriber on a memory topic missed records published while the bus restarted, and so could a consumer group there (#814), and a new subscription started at the wrong record after a restart (#829): both fixed by #820. The last member of a suspended pool wasn't woken by a record that only it watches (#844, fixed by #846). **Done** | `main` | decided in each PR |
| 0b | **The API check** follows each exported name to its declaration, through TypeScript's own API, and compares that declaration and the package's own ones it uses. It also runs when only a `package.json` changes. Rule `tool.api-check` says what it compares. It builds on the dependency updates in #815. **Done** (#817, #836) | `main` | none |
| 0c | **A switch in the test config** for the browser engine and for longer waits, off by default. **Done** (#825) | `main` | none |
| 0d | **The host bench,** with its own command, in the gate's image. **Done** (#818, #833) | `main` | none |
| 0e | **A Node test project** for the pure modules, and a type check without browser types. **Done** (#826) | `main` | none |
| 1a | **Tests of today's behaviour:** the order of events, and calls from inside a listener. **Done** (#842) | branch | none |
| 1b | **The same for bus recovery,** start-up and `destroy()`. **Done** (#843) | branch | none |
| 1c | **The same for sleep,** wake, pools and routing. **Done** (#841) | branch | none |
| 2a | Kernel types to their own file. **Done** (#848) | branch | update needed |
| 2b | Kernel: config and manifest rules to their own file, as functions. **Done** (#850) | branch | none |
| 3 | Split `controller-respond.test.ts`. **Done** (#849) | branch | none |
| 4a | Controller: responders, host subscriptions and the watch connection to their own files. **Done** (#851) | branch | none |
| 4b | Controller: taps, pool hubs and queued calls to their own files. **Done** (#856) | branch | none |
| 5 | Controller: bus recovery as a step. **Done** (#862, changeset in #865) | branch | none |
| 6 | Kernel: the idle check as functions, the wake queue as a step, and the code that puts isolates to sleep and wakes them to its own file. **Done** (#867) | branch | none |
| 7a | Kernel: host calls and isolate messages to their own files, their rules as functions. **Done** (#874) | branch | none |
| 7b | Kernel: bus calls and inspection to their own files. **Done** (#877) | branch | none |
| 8a | Kernel: start, stop and restart to their own files, their rules as functions, with the code that runs the supervisor's effects. **Done** (#878) | branch | none |
| 6b | Kernel: waking many isolates takes less time, with the wake queue still a step and no visible difference ([What got slower](#what-got-slower)). It came before 8b. **Done** (#876) | branch | none |
| 8b | Kernel: pool rules as functions, bus events to their own file, and the final wiring. **Done** (#879) | branch | none |
| 9 | Close: the reasons in the limits list, the design document, this plan's status, the plans index and the history. **Done** (#880) | branch | none |

- **Order:** the controller comes before tasks 6 to 8b, because the kernel's wiring depends on it. 1a to 1c come before any code moves. Task 3 can run beside 4a and 4b. 6b has its own PR after 7a and before 8b, which changes the same files.
- **Task 5 stays whole,** since half a step would leave the same state with two owners. If it grows too large, there is one safe seam: first `bus/recovery.ts` with its tables, not used yet, then the wiring.
- **`main` is merged into the branch every day** (ADR 0029, decision 8).
- **Task 2a's Site impact:** two feature pages in `isoloop/web`, placement and restart, cite `kernel.ts` for types that move. The follow-up PR there is isoloop/web#555. It stays unmerged until the milestone has landed and a `next` version from `main` is published.

## Test plan

### Every task that moves code, and 6b

- The full `host` suite and the tests of 1a to 1c pass with their assertions untouched. Only imports may change.
- Each Vitest project runs the tests it ran before, plus the new ones.
- The API check reports no change.
- The PR states each bundle's change and the growth against the ceiling so far.
- `pnpm limits --record <milestone branch>` has written the figures that fell, and `node scripts/limits/limits.ts --growth <milestone branch>` shows no higher total and no higher largest figure for `packages/host`.
- The layout test and `import/no-cycle` pass. Diagram citations, `docs/guide/map.json` and the rules' code paths follow the code in the same PR.
- For a new pure module: its tests run in the Node project, the type check without browser types passes, and the search for `Date`, `Math.random` and `globalThis` finds nothing.
- **Firefox, before the merge of tasks 4a, 4b, 5, 6, 6b, 8a and 8b,** and of the fixes in 0a that touch bus recovery: the host tests once, one file at a time, which must pass, and five times with longer waits, all files in parallel and two runs at once each time. A failure is explained before the merge. The runs with longer waits are a search for order and timing faults, on a machine running nothing but those two runs: one run alone on a quiet machine rarely shows them. A pass there shows nothing, because a longer wait can hide a delay; only the run with one file at a time and normal waits counts as passing. A failure counts as explained when its cause is found, or when the same runs on the base commit show the same failure.

### Task by task

| # | Files | Tests |
| --- | --- | --- |
| 0a | `packages/host`, `packages/runtime`, `packages/bus`, `packages/protocol`, `docs/adr/`, `.archeion/rules/` | Each fix has a test that fails without it. For #813: restart, resume and a bus restart while the old worker shuts down. For #812: a record published from the `suspended` event. For #844: pools of one, two and three members, with the watching member last to shut down. For #814 and the wrong starting record: `earliest`, `latest`, consumer groups and compacted topics, and the first start after a page reload |
| 0b | `scripts/ci/api-check.ts`, `scripts/ci/api-surface.ts`, `scripts/docs/read-api.ts`, `scripts/docs/read-surface.ts`, `CONTRIBUTING.md`, `docs/adr/`, `.archeion/rules/` | Nothing reported when nothing changed, when types move out of `kernel.ts`, when a re-export moves, when a private type is renamed, or when an `@internal` member changes. Reported: a parameter of `createKernel` added, retyped or removed; `createKernel` renamed or removed; a type switched to another of the same name, in one file and across files; one real change made together with a move; a field removed from `client.d.ts` in `packages/vite`; a type marked `@internal` that a public export leads to; an entry point or a package that is gone |
| 0c | `vitest.config.ts`, `scripts/test/long-waits.ts` | With the switch off, the same projects, engines and tests run as before |
| 0d | `bench/` | A short run gives every figure. It reports only, and nothing fails on it. It measures `kernel.request`, `kernel.respond` and `kernel.subscribe` under load; spawning, restarting and waking an isolate; the 50 ms check with many isolates; many publishes while no bus runs; and many wakes when no start is free |
| 0e | `vitest.config.ts`, `packages/host/tsconfig.pure.json`, `scripts/pure/`, `package.json` (`test:node`, `typecheck`), `CONTRIBUTING.md` | A planted `setTimeout`, `performance`, `MessageChannel`, `Worker` or `document` fails the type check, and `supervisor/machine.ts` passes it. The Node project takes `*.node.test.ts` and the browser project leaves them out, so no test runs twice. `pnpm typecheck` and `pnpm test:node` run them, so CI does, and the Node project has a test from the start. A value imported from a module outside the checked list fails the check; only type imports may come from elsewhere. Before the branch was cut, the check was also tried on sketches of the rules the trial didn't check: config, "may it start", and "is this message accepted". All three passed, so the module table stands. The config rules need one more file on the list of pure modules (2b) |
| 1a to 1c | test files in `src/kernel/` and `src/bus/` | [Tests before the split](#tests-before-the-split) |
| 2a | `kernel/kernel-types.ts` | Existing tests |
| 2b | `kernel/config-rules.ts`; `packages/host/tsconfig.pure.json` lists it, and also `packages/protocol/src/topics/delivery.ts`, whose check of the delivery settings it uses | Every config error code, and which one wins when a config has two faults |
| 3 | `bus/controller-respond.test.ts` and the files split from it, `packages/host/test/scripted-bus.ts`, `packages/host/tsconfig.json` | The same test names and the same count, all passing, before and after |
| 4a | `bus/controller-types.ts`, `bus/responders.ts`, `bus/host-subscriptions.ts`, `bus/host-watch.ts` | Existing tests. The tests that call `createBusController` directly keep doing so, with the same options |
| 4b | `bus/taps.ts`, `bus/hubs.ts`, `bus/calls.ts` | As 4a |
| 5 | `bus/recovery.ts` | Tables of state, input and effects: a crash while loading, with calls waiting and with subscriptions; a second crash before the first restart; giving up for good; `destroy()` during a restart; the order in which responders, subscriptions and publishes go out. `createBusController` keeps its options here too |
| 6 | `kernel/idle.ts`, `kernel/wake-queue.ts`, `kernel/sleep.ts` | Tables with synthetic clocks: start order, the limit of concurrent wakes, an isolate stopped or restarted while it waits, and one that waits for its old worker, counted as the fix for #813 counts it |
| 7a | `kernel/message-rules.ts`, which includes whether the host accepts an isolate's `ready`, `kernel/host-calls.ts`, `kernel/messages.ts` | Every refusal code of a host call, late messages from an old worker, and a call from an isolate that is stopping |
| 7b | `kernel/bus-calls.ts`, `kernel/inspection.ts` | Existing tests, which cover the order of `kernel.request`'s checks. Every message text of an error stays the same |
| 8a | `kernel/lifecycle.ts`, `kernel/workers.ts`, `kernel/feed.ts` | Tables: start while the old worker is closing, after a stop and after a suspend; restart in each state |
| 6b | `kernel/wake-queue.ts`, `kernel/sleep.ts` and `kernel/wake-queue.node.test.ts` | The browser tests pass untouched. In the tables only the form of one input changes: who has an id now is looked up one at a time. New rows: a start that wasn't queued or asked for returns the state it was given, and while there is room, a round looks up no isolate past the one it starts. Seeded random scripts against the kernel from before the change: the same messages, events, warnings, places read and states. The faulty edits of task 6 are made again. The time of each case in [What got slower](#what-got-slower), and of the ones #867 lists besides, before task 6, before this change and after it, with one pool and without |
| 8b | `kernel/pool-rules.ts`, `kernel/bus-events.ts`, `kernel/kernel.ts`, and `kernel/sleep.ts` and `kernel/feed.ts`, which start using the pool rules | Tables: which members a pool crash takes along; which wake together; when a pool may sleep. The initialisation order in `createKernel`, with a bus worker that fails to start |
| 9 | `scripts/limits/baseline.json`, `sleep-workers.ts` from `packages/host/src/__fixtures__/` to `packages/host/test/`, `kernel/bus-calls.test.ts`, `kernel/config-rules.node.test.ts`, `docs/design/system-design.md`, this plan, `docs/plans/README.md`, `docs/plans/history.md` | `pnpm limits` and `pnpm docs:check`. New: how often and in what order `publish` and `request` read a topic's name, and that only `inspect: true` keeps an isolate out of a pool |

### Tests before the split

**The proof for each test is that it fails on its faulty edit.** The 22 edits below passed every test when they were tried at 4f4a9f01. Fixes merged since then brought tests of their own, so each edit was tried again at 6e880c4f, where the branch starts: five failed a host test by then and needed no new one, and 17 still passed everything. **Since tasks 1a to 1c each of the 22 fails a host test.** #841, #842 and #843 name the test for each edit.

| Task | Faulty edits, in words |
| --- | --- |
| 1a | Event listeners run before the inspection feed. Isolates are judged before the bus in one tick. An isolate's `spawned` input is handled before its worker is stored. `bus:ready` comes after `bus:recovered` and the other start-up events. `bus:restart` comes after the isolates are connected again. `bus:failed` comes after the isolates are told that the bus is gone. An error in a `kernel.subscribe` callback isn't caught (7) |
| 1b | `destroy()` ends the bus before the isolates have stopped. A pending bus restart survives `destroy()`. An isolate that is gone keeps its queued connection. A cancelled request stays queued. Requests queued while no bus runs have no limit. Isolates aren't told when the bus fails for good (6) |
| 1c | Host lag is counted after the isolates are judged. Sleeping headless isolates aren't woken by a new bus. A failed spawn doesn't put idle isolates to sleep. The bus isn't told that a sleeping isolate was stopped. Clocks don't restart on the page's `resume` event. The fallback of a removed isolate can still respawn it. Canvas resize observers, the page's listeners or the 50 ms check stay after they should end (9) |

**The five that failed a host test before 1a to 1c:**

- **1b:** `destroy()` ends the bus before the isolates have stopped (`kernel/destroy.test.ts`); a cancelled request stays queued, and queued requests have no limit (`bus/controller-limit.test.ts`); isolates aren't told when the bus fails for good (`bus/reattach-while-loading.test.ts`).
- **1c:** sleeping headless isolates aren't woken by a new bus (`kernel/start-during-suspend.test.ts`).

Two more edits were caught, but not by a host test about them: events delivered in a microtask instead of at once (1a), and the current route not published again after a bus restart (1c). They have a host test now too.

**Also covered:**

- **1a, calls from inside a listener:** `stop()` from the `loading` event, `stop()` and `restart()` from `isolate:crash`, and stopping and spawning the same id from `isolate:crash`.
- **1a:** an isolate's bus connection is closed before `isolate:failed` is reported.
- **1b:** after a second bus restart, every host call still reaches the live bus worker; the order in which publishes go out after a bus crash; the bus worker failing to start while `createKernel` is still running; `bus:seed_rejected`.
- **1c:** after an isolate's second restart, every host call and message still reaches its live worker; an isolate that is started again while its old worker is still shutting down to sleep, as the fix for #813 leaves it on `main`. Also `route:state_dropped`.

**What these tests must not pin.** A later fix shouldn't have to change a test that is meant to stay as it is, so they leave known bugs out:

- an isolate's last record, published just before `destroy()` ends the bus (#830). The test that the bus outlives the isolates publishes early in `onShutdown` and keeps the handler running until the record has arrived
- `spawn()` and pending publishes after `destroy()` (#810)
- calling `destroy()` or `stop()` from a listener while `destroy()` is stopping the isolates
- what an isolate publishes while it stops, if the bus restarts in that time
- publishes an isolate makes together once the bus has failed for good. The test that isolates are told uses a single publish
- restarting an isolate from its own `stopped` event
- stopping and respawning, from a listener, an isolate that waits to wake
- waking an isolate from a listener while waiting ones are being started, which can start more at once than `maxConcurrentWakes`
- an isolate refused for its version, whose start code runs first (#750)
- a pool that falls asleep before the bus is ready, and isn't woken by the topics its members watch (#845)
- `kernel.restart()` from an `isolate:crash` listener, or from `isolate:state` on `restarting`, which waits out the crash's backoff
- a `kernel.subscribe` made and ended while no bus runs, which stays connected on the next bus
- `kernel.restart()` from an `isolate:state` listener on `failed`, which leaves the fallback over the running isolate
- a `kernel.request` made from a responder's `abort` listener as the bus dies, which can miss the next bus (#864)
- a manifest getter that restarts its isolate while the bus restarts (#872)
- a `kernel.watch` made while the contracts load, which isn't told when they fail

One known bug is pinned on purpose: `stop()` from `isolate:crash` reports `isolate:state` events out of order (#809). The split has to keep today's order, and the later fix changes that test.

## Release round

On one head commit, with `main` merged in (ADR 0029, decision 9):

- [x] full CI is green, with the end-to-end tests in all three engines;
- [x] every per-PR check is green, and the steward's only open item is the maintainer's review;
- [x] independent verification of the whole milestone passes;
- [x] **the benchmark gate and the host bench,** each for the `main` commit last merged into the branch and for the branch's head, in one session on bench machine 1, started only on the maintainer's word. The gate run of the head decides; the host bench reports only. Run on 2027-01-02: the gate passes on the head, and the host bench shows two figures slower ([What got slower](#what-got-slower));
- [x] the host tests in Firefox: one file at a time, all passing. They also run there with longer waits, all files in parallel and two runs at once, five times (ten runs), on a machine running nothing but those two runs, to look for order and timing faults: any failure is traced to a cause that was there before the split, and a pass there is not evidence;
- [x] the faulty edits, written again for the final code, each fail a test, apart from any that a task PR set aside with its reason. 92 of 98 fail a test, and #881 gives the reasons for the other six;
- [x] each host page is within the size ceiling, counted from the `main` commit last merged into the branch;
- [x] the search for `Date`, `Math.random` and `globalThis` finds nothing in the pure modules, and the type check without browser types passes;
- [x] the API check reports no change between `main` and the branch;
- [x] the done-when above is checked line by line, with the totals over each limit in `packages/host` before and after. All of it is met. The totals over the limits went from 1,656 to 0 for lines per file, from 1,562 to 301 for lines per function and from 97 to 42 for complexity.

**Write-up:** the landing PR's description has the before and after tables: bundle sizes, the benchmark gate, the host bench and the limits. It names the two accepted differences and [what got slower](#what-got-slower). There is no demo, since users see nothing new.

## Risks

- **Order.** A page can see the order of events, and engines differ in how they interleave ports and timers. Tasks 1a to 1c and the Firefox runs are there for this.
- **Initialisation order.** `createBusController` starts its worker while `createKernel` is still setting up. Moving code into factories can break the case where the worker fails to start.
- **Size.** The split adds code to every host page. It ends 584 to 593 B under the ceiling.
- **Speed.** Waking many isolates and queueing many messages while no bus runs got slower ([What got slower](#what-got-slower)). What the whole split costs: in the host bench, `kernel.publish` while no bus runs handles 19 to 23% fewer calls per second, and the 50 ms check with 100 isolates makes 5 to 6% fewer passes per second. No other figure shows a clear difference.
- **Fixes on `main` meanwhile.** A fix to code that has moved conflicts with the branch and is carried over by hand. A fix that changes behaviour the new tests pin turns a sync red without any conflict.
- **The rules' README is generated,** and each task that moves code rewrites it. So a rule change on `main` conflicts with the branch.
- **Backports.** After the split, a cherry-pick to a release branch that touches these files has to be redone by hand.

## Not in this milestone

- **A separate `@isoloop/core` package.** It waits for a second shell that needs it, and for an ADR, since it would be a new published package.
- **The router and the balancer.** The router is one file within every limit, and [ADR 0017](../adr/0017-opt-in-balancer.md) keeps placement policy out of the kernel.
- **WASM.** Nearly all of the kernel's work is Web API calls (workers, `MessageChannel`, timers, the DOM), which WASM can't make directly.
