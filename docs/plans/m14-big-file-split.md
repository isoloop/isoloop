# M14: Big-file split

## Why and where

A few source files have grown until a change to one of them is hard to read and review. Leaving out blank lines and comments, `broker.ts` in `@isoloop/bus` has 1,626 lines, `kernel.ts` in `@isoloop/host` 1,614, the worker DOM 1,136 and the balancer 865, most of it in one function of 762. [ADR 0021](../adr/0021-source-layout-and-entry-points.md) left them whole so that its moves could be shown to change nothing before `0.1`, and said each would be split along its seams later. `broker.ts` has grown since then, mostly from new features, so splitting it once isn't enough: something has to say when a file is due.

The milestone does two things: it sets limits on size and complexity that CI holds every file to ([ADR 0032](../adr/0032-size-and-complexity-limits.md)), and it splits the files outside `@isoloop/host` that are over them. It's in `0.3`, after the library work of [M9 Large-file editor](m9-large-file-editor.md) and [M8 Watchers](m8-watchers.md) W2 ([ADR 0029](../adr/0029-delivery-workflow.md), decision 11), and changes no version. Agreed on 2026-12-26.

**Status:** Done (2026-12-26). Tasks 1 to 13 and the release round are done, and M14 merged into `main` as one PR, [#791](https://github.com/isoloop/isoloop/pull/791), which lists each package's totals before and after.

## Goal

The large source files outside `@isoloop/host` are split along their seams, with no change to behaviour or published types, and new code is held to a size and a complexity from then on.

**Done when:** Every source and test file outside `@isoloop/host` is within the file-length limit of ADR 0032, except `packages/cli/src/migrate/0.2/publish.ts`, which stays listed with its reason. Broker and balancer are split along their seams. For each package outside the host, no total over a limit is higher than when the milestone started, the release round lists each total before and after, and every item still listed, in any package, has a recorded reason. The API check reports no change, every bundle is within its budget, and it ships with no changeset.

**Depends on:** M9's library tasks and M8 W2's bus tasks, all merged by 2026-12-17.

**Touches:** `packages/bus`, `packages/dom`, `packages/balancer`, `packages/protocol`, `packages/devtools`, `packages/cli` (restructuring; in `cli` only tests); `packages/runtime` (additive, two tests' imports); `packages/host` (additive, a comment in one test); repo tooling (restructuring: the lint config and CI).

`@isoloop/host` isn't split, and changes only in a comment of one test. Its three long files (`kernel.ts`, `controller.ts` and `controller-respond.test.ts`) are listed with their figures, and [M11 Pure kernel core](m11-pure-kernel-core.md) splits them, so `kernel.ts` isn't cut twice.

## One branch, one pull request

M14 is an exception to the flow in ADR 0029, agreed by the maintainer on 2026-12-26. Nothing else is being built on `main` at the time, and the change is easier to judge whole.

- **One branch,** `refactor/m14-big-file-split`, from `main`, and one PR into `main` with everything: this plan, ADR 0032, the limits and the splits. It isn't a `milestone/*` branch and has no task PRs.
- **Each task below is one or more commits.** A commit that only moves code is kept apart from one that changes it where that's possible. Where a class or a function takes over part of a file, one commit moves the code and adds its new wiring. Each commit passes its own checks.
- **Independent verification** covers each package when its commits are finished, then the whole PR at its final commit.
- **The maintainer reviews the PR,** ADR 0032's text included, in place of a review of the ADR on its own. That review stands in for gates 2 and 3. Nothing merges before it.
- **When the maintainer accepts ADR 0032,** one commit sets its status, its four rules and its row in the ADR index, and takes "(proposed)" out of ADR 0021's note. Independent verification of the whole PR, and the maintainer's word to merge, are given at a head that includes it.
- **It lands as a merge commit,** on the maintainer's word, so `git bisect` can reach each commit.

The rest of ADR 0029 holds: the release round and the parallel-work rule. The review of how the workflow went follows M11 Pure kernel core, the first milestone on it.

## The split

Line counts leave out blank lines and comments. A figure with "about" is an estimate from the code's regions; the others are measured.

| File | Lines | After | New files, beside it |
| --- | --- | --- | --- |
| `bus/src/broker/broker.ts` | 1,626 | 424 | `connection.ts`, `check.ts`, `requests.ts`, `delivery.ts`, `publishing.ts`, `seeding.ts`, `hub-joins.ts`, `taps.ts`, `stats.ts` |
| `dom/src/worker/dom.ts` | 1,136 | 372 | `event-target.ts`, `style.ts`, `handlers.ts`, `elements.ts`, `document.ts`, `recorder.ts` |
| `balancer/src/balancer/balancer.ts` | 865 | 215 | `settings.ts`, `members.ts`, `pools.ts`, `moves.ts`, `others.ts`, `bisect.ts`, `spikes.ts`, `backlog.ts`, `relief.ts`, `release.ts`, `packing.ts`, `report.ts` |
| `bus/src/storage/opfs.ts` | 589 | 440 | `files.ts`, `offsets.ts`, `segments.ts` |
| `bus/src/server/server.ts` | 588 | 184 | `load-contracts.ts`, `held-port.ts`, `metrics.ts`, `control.ts`, `early.ts` |
| `protocol/src/topics/watches.ts` | 544 | 394 | `watch-topic.ts` |
| `devtools/src/views/views.tsx` | 517 | 281 | `isolates-view.tsx` |

- **State in the bus** moves into classes with `#private` fields that own it and take their callbacks as options, as `WatchBook`, `PoolBook` and `Pacer` do now.
- **State in the balancer and the bus server** moves into factories. Each variable has one owner, and the others read it through a function.
- **The worker DOM's nodes stay in one file.** They refer to each other with `instanceof`, so a file per class would make import cycles.
- **`createWatches` stays whole,** apart from two inner functions that use nothing of its state. Breaking it up doesn't fit the watch chunk's bundle budget.
- **`packages/cli/src/migrate/0.2/publish.ts` stays whole.** It's the shipped codemod for one past version.

## Tasks

| # | Task | Kind | Tests |
| --- | --- | --- | --- |
| 1 | ADR 0032, its rules and this plan | docs | `pnpm rules:check`, `pnpm docs:check` |
| 2 | The limits in the lint config, the recorded figures and their check in CI | tooling | Planted cases: each limit, each way past the check, and the label |
| 3 | Worker DOM into seven files | move | The `dom` project and the adapters' suites; the built JS has the same lines in another order |
| 4 | Bus: connection types, OPFS helpers, and the server's contracts, held ports and metrics | move | `bus` and `bus-browser` |
| 5 | Bus: open requests and delivery become classes | change | `bus`, `bus-browser` and the end-to-end suites |
| 6 | Bus: publishing and seeding; each message handled by the part that owns it | change | as task 5 |
| 7 | Bus: hub joins and taps | change | as task 5 |
| 8 | Bus: the server's control messages | change | `bus` and `bus-browser` |
| 9 | Balancer: members, report and moves | change | `balancer` and `balancer-browser` |
| 10 | Balancer: spikes, bisect, backlog and packing | change | as task 9 |
| 11 | `watches.ts`: types and pure rules out. Devtools: the Isolates view out | move | `protocol`, `bus` and `devtools` |
| 12 | The long tests: `balancer.test.ts`, `broker.test.ts` and `mcp.test.ts` | move | The same test names, all passing, before and after |
| 13 | Close: ADR 0032 and its rules accepted, a reason on every item still listed, the diagrams' citations, `map.json`, this plan's status | docs, data | `pnpm limits`, `pnpm docs:check` |

Every split commit also keeps these:

- the API check reports no change;
- every bundle is within its budget, with the change in size stated in the PR;
- the layout test and `import/no-cycle` pass, and the diagrams' citations, `docs/guide/map.json` and the rules' `code` paths follow the moved code;
- no figure in `scripts/limits/baseline.json` rises (`node scripts/limits/limits.ts --growth <commit>`).

## Release round

On the PR's final commit, with `main` merged in (the benchmark gate ran before the last merge of `main`, which changed only plan files):

- [x] full CI is green;
- [x] every per-PR check is green, and the steward's only open item is the maintainer's review;
- [x] independent verification of the whole PR passes;
- [x] **one benchmark gate run** on bench machine 1 against the recorded baseline ([`bench/README.md`](../../bench/README.md#the-gate)), started only on the maintainer's word. Tasks 5 to 7 change calls on the bus's publish and delivery paths, so the run shows any difference, in either direction;
- [x] the done-when above is checked line by line, with each package's totals before and after.

## Risks

- **Hot paths.** Tasks 5 to 7 add a few calls per publish and per delivery. The pumps and the pacer stay inside one class. What it costs isn't known until the gate run.
- **Bundle size.** Breaking up a class or a closure costs a few hundred bytes each. The bus worker and the balancer have room for the estimate; the watch chunk doesn't, which is why `createWatches` stays whole.
- **Fixes on `main` meanwhile.** A fix to code that has moved conflicts when `main` is merged in.
- **Backports.** After the split, a cherry-pick to `release/0.2` that touches these files has to be redone by hand.
- **The site's feature proofs** cite one test that task 12 moves (to `quarantine.test.ts`), so the PR's Site impact is `update needed`.
