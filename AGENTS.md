# isoloop/isoloop

The Isoloop library: the `@isoloop/*` packages, their tests and benches, and the docs that change with the code (`docs/guide`, `docs/adr`, `docs/design`, `docs/diagrams`). Setup, scripts, branches and code rules are in [`CONTRIBUTING.md`](CONTRIBUTING.md). How changes get published and checked across both repos: [`isoloop/web` ADR 0004](https://github.com/isoloop/web/blob/main/docs/adr/0004-publishing-and-governance.md).

## Definition of done

A change is done when all six hold:

1. **Tests** cover it, and `pnpm check` plus CI are green.
2. **A changeset** describes it for the package changelogs (`pnpm changeset`), as it is at this commit. It never says what comes later ("in a later task", "nothing uses it yet"): changesets ship together at the next version, so the follow-up may land first and the sentence is then false. An internal-only change (tests, CI, benches, refactors that leave the published `.d.ts` alone) takes the `no-changeset` label instead.
3. **Docs** match it, written with the `docs` skill: TSDoc for every public export it touches, and `docs/guide` when behaviour users rely on changes. The API check fails a PR whose published types changed without docs.
4. **Site impact** closes the PR description: `none`, `update needed`, or `done in web#N`. Site-worthy means a new capability or a behaviour change users see, new or changed measurements, site copy the change makes wrong, or a newly found limitation.
5. **When Site impact is `update needed`,** open the follow-up in `isoloop/web` in the same session, using its `publish` skill, while the context is fresh. For a PR into a milestone branch, the web PR stays unmerged until the milestone has landed on `main` and a `next` version from `main` is published.
6. **A breaking change to a stable API** ships with a codemod in the same PR: a `breaking:` changeset, and before/after fixtures under `packages/cli/src/migrate/<version>/` ([ADR 0019](docs/adr/0019-versioning-and-releases.md), decision 10).

## Claims and wording

- **Positioning:** Isoloop lets you separate the UI from the work behind it, with the bus as the model the parts share (optional in the browser). Docs show ways to split an app, such as moving state and heavy work into headless isolates, as patterns, not rules: how an app is split is the developer's call. It's a complete toolchain: containment, restart and catch-up, a bus with retention, replay and durable history, placement as a switch, with React, Preact or plain DOM. It costs CPU, memory and start-up time, and the docs say so plainly.
- **Performance is a measurement:** device, build, version, and the numbers. Compare Isoloop with native as measured results, in both directions. CI asserts Isoloop's own budgets and reports native ratios.
- **Docs describe the code as it is.** Check a claim against the implementation before writing it; when they disagree, fix whichever is wrong in the same PR.

## Decisions and review

- **One PR per task** from a plan's task table.
- **ADRs** record decisions; the maintainer reviews each one on its own, and it's committed once the review ends.
- **Rules:** for what holds today, read [`.archeion/rules/README.md`](.archeion/rules/README.md); an ADR change updates `.archeion/rules/` in the same PR ([ADR 0026](docs/adr/0026-rules-registry.md)). For the steward: rules that don't match what the ADR says are a must-fix.
- **The maintainer reviews** ADRs, docs-only PRs in this repo, and new public API.
- **Merging:** a code PR merges only when every check is green and it has passed independent verification at its head commit, and it merges at that commit (`--match-head-commit <sha>`). A sync of `main` into a milestone branch that merges without conflicts merges on green, with no verification of its own. A sync with conflicts stops at the last commit of `main` that merges cleanly; the conflict is resolved in a `chore/` PR whose head is the merge of `main`, judged and verified on the resolution, and merged with a merge commit ([ADR 0029](docs/adr/0029-delivery-workflow.md), decision 8). A PR the maintainer reviews (the line above) waits for that review.
- **Branches:** PRs target `main`, the next version, except a milestone's task PRs (next bullet). `release/0.N` (the current minor's line, `release/0.2` now) takes only cherry-picks of fixes already merged on `main`, each in a PR linking the `main` PR ([`CONTRIBUTING.md`](CONTRIBUTING.md#releases)).
- **Milestone branches** ([ADR 0029](docs/adr/0029-delivery-workflow.md)): new behaviour and refactor milestones are built on `milestone/m<N>[-<phase>]-<slug>`. A milestone's task PRs target that branch instead of `main` and are squash-merged; a PR resolving a sync's conflicts merges with a merge commit. `main` is synced into it daily, and on any day another milestone lands, through a PR with a merge commit. Fixes go to `main` first. The branch lands on `main` as a merge commit, after the release round and the maintainer's gate. Every other PR into `main` is squash-merged. M8 Watchers W2 and M9 Large-file editor, started before ADR 0029, finish PR by PR on `main`.
- **Parallel work:** a restructuring change (a refactor, move, rename, split, or a behaviour change other code relies on) never runs alongside another milestone touching the same package. Each plan's Touches line says what it touches; an unplanned restructuring overlap stops the work and goes to the maintainer. The rule also covers chores on `main`; fixes are exempt.
- **Releases:** each stage and finish run of `release.yml` needs the maintainer's explicit word for that release, and only the maintainer approves what's staged on npm. The finish run creates the tag; nobody pushes `v*` tags by hand ([`CONTRIBUTING.md`](CONTRIBUTING.md#releases)).

## Handing over a task

- **Work that needs judgement** stays with whoever holds the context of the decisions behind it: ADRs and other decisions, design, public API, generators and checks, changes across several packages, and anything that may contradict an ADR or a plan.
- **A well-specified task with checks behind it** (a guide from a plan's task row, site plumbing, a mechanical fix) can be handed over with a brief. The brief names the task, the plan row, the files to read (this file, the docs rules, the skill it needs), the worktree, and what may be merged.
- **Either way,** one PR per task, and the rest of this file applies as written.
