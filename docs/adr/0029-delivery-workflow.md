# ADR 0029: Delivery workflow

- **Status:** Accepted (2026-12-08, proposed the same day, #637), from a grilling with the maintainer in four rounds. Amended 2026-12-16 (#724): commits after the verification of a code PR into `main` (decision 7). The maintainer didn't review this amendment on its own: its four questions were answered by the recommendations of an independent review, under the maintainer's approval, given the same day, to finish M8 Watchers W2 that way. Corrected 2026-12-16 (#727): the amendment's narrow check asked for more than its decision did (the note at the end of the amendment); the correction came from the amendment's review, and the maintainer didn't review it on its own either. Amended 2026-12-26: M14 Big-file split is one branch and one PR (decision 11).
- **Date:** 2026-12-08
- **Amends:** [ADR 0009](0009-toolchain.md#amended-2026-11-27-what-runs-when): pushes to `milestone/*` branches run CI like pushes to `main` (decision 6). Records changes to `main`'s ruleset and to a repo setting, which the maintainer makes (*Settings*, below).
- **Touches:** [ADR 0009](0009-toolchain.md) and [ADR 0019](0019-versioning-and-releases.md), decision 5, only to name the current `release/0.N` branch in place of `release/0.1`. How a milestone branch gets a preview on npm is a separate amendment to ADR 0019, written after this ADR is accepted.

## Context

Today two or three milestones land on `main` at the same time, PR by PR. A `next` version cut for one milestone ships the other's half-built PRs with it. The maintainer wants a feature to reach `main` whole, and never to ship half-built work in `next`.

The forces:

- **A feature reaches `main` whole.** Its tasks collect somewhere else first, and they land together, after a check of the whole feature.
- **Conflicting work never runs in parallel.** Two milestones that restructure the same package conflict on every sync. Planning finds those dependencies before any branch is cut, not during the work.
- **The work is visible, the drafts are not.** The repo is open source, so accepted work suits a public board. Requests before the first gate are unreviewed: a public intake would publish them, and with them private material or security reports.
- **Each task stays reviewable.** A milestone of a dozen tasks can't be reviewed or bisected as one diff, so each task stays its own PR and its own commit.
- **Fixes don't wait.** A bug on `main` is fixed on `main`, not on whichever branch found it.

This ADR applies to `isoloop/isoloop`. `isoloop/web` keeps targeting `main`.

## Decision

### 1. What goes through the stages

New behaviour goes through the stages and gates below. Refactor milestones do too (M11 Pure kernel core, M14 Big-file split): they take a milestone branch and start at Planning, since there's no product question to answer.

Everything else goes straight to `main` as today: fixes, backports, chores, Dependabot updates, docs-only PRs and version PRs. A code PR among them still needs independent verification at its head commit (decision 7).

Rules: `tool.delivery-scope`, `tool.refactor-milestones`

### 2. Stages and gates

A milestone moves through these stages, with three gates. The maintainer holds every gate.

1. **The product stage.** A request is weighed for its value, and gets a verdict: build, defer or reject. It's also placed: which release, and what it depends on. A rejected request isn't placed. A request that becomes a [`would-like.md`](../would-like.md) entry links its history bullet.
2. **Gate 1: product to planning.** The maintainer can overrule the verdict here.
3. **Planning** (decision 4).
4. **Gate 2: the plan and its ADR accepted.**
5. **Implementation,** on the milestone branch (decisions 6 to 8).
6. **The release round** (decision 9).
7. **Gate 3: merge to main** (decision 10).

The stages are called "release round" and "merge to main", never a bare "release": neither publishes a version.

Rules: `tool.delivery-stages`, `tool.delivery-gates`

### 3. Two boards

Two GitHub Projects in the `isoloop` org track the work. Their cards are draft items, not issues.

- **A private board for requests before the first gate,** with the stages Inbox, Product and Gate 1. It isn't linked to the repo or from anywhere public.
- **The public "Isoloop delivery" board,** linked to `isoloop/isoloop`, with the stages Planning, Gate 2, Implementation, Release round, Gate 3, Done, Deferred and Rejected. At gate 1, a request gets a delivery card: a reviewed public summary of what was asked, the verdict and the reason. Its private card is archived.

Both boards have the fields Stage, Milestone id, Plan and Touches. Cards move through the working stages as the work progresses. A card leaves a gate only on the maintainer's word. Links go one way: a card links to the repo, and nothing public links to a card.

Planned milestones get a delivery card with the milestone's name and its plan link. Running milestones that finish the old way (decision 11) get one at Implementation.

Nothing that isn't public goes on either board, and no security reports ([`SECURITY.md`](../../SECURITY.md)). Delivery cards follow the public copy rules: performance as measurements, generic devices, plain wording.

Rules: `tool.delivery-boards`, `tool.delivery-board-content`

### 4. Planning

- **Planning looks at the work from three sides:** the product, the implementation and the tests. The drafts are merged into one plan, which is reviewed before gate 2.
- **The plan opens with "Why and where",** above its Goal: the request and its placement from the product stage.
- **The plan adds a test plan for each task and a release-round checklist,** which says, among other things, whether the round runs the benchmark gate.
- **The plan says what the milestone touches** (decision 5).
- **The plan and its roadmap row go to `main`.** The plan's PR reserves the number of the milestone's ADR, if it has one. The ADR and its rules change are the first PR on the milestone branch.

Rules: `tool.delivery-plan`

### 5. Parallel work and the Touches line

Every change is either **additive** or **restructuring**. Restructuring is a refactor, a move, a rename, a split, or a behaviour change that other code relies on.

- **Restructuring never runs alongside another milestone touching the same area.** Additive work may.
- **The unit is the package** (each of the fourteen, plus "repo tooling"). A restructuring of a package's exports also counts the packages that import it. A plan may narrow an entry to one module when its review agrees.
- **Plans carry a Touches line** under "Depends on", for example ``**Touches:** `packages/bus` (additive), `packages/host` (restructuring)``. A first call is made at gate 1. Planning writes the binding line, and gate 2 checks it.
- **The Touches lines are checked before a branch is cut.**
- **An overlap found during the work:** an additive one is added to the Touches line. A restructuring one stops the work and goes to the maintainer. There's no "accept once".
- **The rule also covers chores on `main`** and milestones that finish the old way (decision 11). Fixes are exempt.

Rules: `tool.parallel-restructuring`, `tool.touches-line`

### 6. Milestone branches

- **One branch per plan, epic or phase,** a milestone of one task included. It's named `milestone/m<N>[-<phase>]-<slug>`, for example `milestone/m14-big-file-split`, with no second slash: GitHub's `*` doesn't match `/`, so `milestone/*` covers every such name.
- **Task branches** (`feature/`, `fix/`, `chore/`, `docs/`) target the milestone branch.
- **Two rulesets cover `milestone/*`,** since GitHub applies a bypass to a whole ruleset. The first, with no bypass, requires a PR, blocks force-pushes, requires `main`'s checks (not enforced when a branch is created), and allows both squash and merge commits. The second, `milestone/* deletion`, only blocks deletion, with an admin bypass.
- **Pushes to `milestone/*` run CI as pushes to `main` do:** `check` and `cli-node24`. This amends [ADR 0009](0009-toolchain.md#amended-2026-11-27-what-runs-when), which named only `main` and the release branch.

Rules: `tool.milestone-branch`, `tool.milestone-ruleset`, `tool.ci-push-milestone`

### 7. Task pull requests

- **Every check runs on a task PR,** as on a PR into `main`: CI, the API check, the changeset check, the rules check, the Site impact check and the steward.
- **A code PR merges only after independent verification at its head commit,** and it merges at that commit (`--match-head-commit <sha>`). This holds for code PRs into `main` too. A sync of `main` (decision 8) is the exception: its code was verified on `main`. Independent verification means someone other than the author checks, at that commit, that the change does what its task asked. *(Amended 2026-12-16: on a code PR into `main`, clean merges of `main` and date-only commits after the verification keep it, after a narrow check; see [below](#amended-2026-12-16-commits-after-the-verification).)*
- **Task PRs are squash-merged into the milestone branch.** Syncs of `main` and a sync's conflict PR (decision 8) merge into it with a merge commit instead.
- **The maintainer reviews the same task PRs as on `main`:** ADRs, docs-only PRs and new public exports.
- **Each task PR has its own changeset.** The changesets are proofread together, as one text, in the release round.

Rules: `tool.milestone-task-prs`, `tool.code-pr-verification`

### 8. Syncing with main

- **`main` is merged into a milestone branch every day, and on any day another milestone lands.** Each sync is a PR with a merge commit, the `no-changeset` label and "Site impact: none", merged on green with no verification of its own, since its code was verified on `main`. The API check, the rules pairing and the steward recognise a sync from git and don't judge `main`'s changes a second time.
- **A sync with conflicts isn't merged as a sync.** `main` is synced up to the last commit that merges cleanly. The conflict is then resolved in a `chore/` PR whose head is the merge of `main`, with the resolution in it, and which merges with a merge commit, as a sync does. That PR is judged on the resolution: everything in it that differs from what git's merge writes by itself. The steward reviews that part, and it needs independent verification like any code PR. With the maintainer's `sync-resolved` label, the API check asks the PR for nothing, the resolution's own API changes included, so the maintainer reads the resolution for them first. The rules pairing is waived too, unless the resolution touches `docs/adr/` or `.archeion/`.
- **Fixes go to `main` first** and reach milestone branches through the syncs. A milestone that finds a bug in code it didn't write fixes it on `main`.

Rules: `tool.milestone-sync`, `tool.milestone-fixes-via-main`

### 9. The release round

Before gate 3, a PR from the milestone branch into `main`, synced with `main`, goes through the round:

- the full CI on its head commit;
- every per-PR check, the steward included;
- an independent verification of the whole feature;
- the benchmark gate, when the plan's checklist lists it. It starts on the maintainer's word.

The round is **clean** when it ran on one head commit, every check is green, and the steward's only open item is "Needs the maintainer". Any fix reruns the whole round. One rerun of a known flaky test is allowed, if the flake has an open issue.

A done-when that needs the website counts only from a preview of the round's head commit, or of a commit that differs from it only outside `packages/`. A milestone's web PRs stay unmerged until the milestone lands on `main` and a `next` version from `main` is published.

Rules: `tool.release-round`, `tool.release-round-clean`

### 10. Merge to main and the branch's end

- **At gate 3 the maintainer approves,** which also covers the `maintainer-approved` label. `steward-override` stays the maintainer's alone.
- **The landing is a merge commit,** made at the head commit the round passed (`--match-head-commit`). `git log --first-parent` on `main` shows one commit per milestone, and bisect can still reach each task. Every other PR into `main` stays squash-merged, by convention.
- **The merge publishes nothing.** Versions go out through `release.yml` as before.
- **The branch is deleted after the landing,** through the admin bypass of the `milestone/* deletion` ruleset, once no PR targets it and no preview of it waits for its finish.

Rules: `tool.milestone-landing`, `tool.milestone-branch-deletion`

### 11. Work already started

All `0.3` work already started finishes the old way, PR by PR on `main`: M8 Watchers W2 (its bus tasks included) and M9 Large-file editor. M11 Pure kernel core and M14 Big-file split aren't exempt.

M14 Big-file split is the first milestone on this workflow, taken into `0.3` at the end, after the M9 editor and the M8 W2 bus tasks. A review of how it went follows it, and any amendment it leads to is decided before the next milestone branch is cut.

Clarified 2026-12-09: "the M9 editor" means the library rows of [M9 Large-file editor](../plans/m9-large-file-editor.md#tasks) (the rows numbered L in its task table), not its app rows. The app rows build the example in `isoloop/web`, which is tagged after `0.3.0`, so M14 Big-file split's branch doesn't wait for them. A library row that is a fix doesn't hold the branch either (decision 5).

Amended 2026-12-26: M14 Big-file split doesn't take a milestone branch. The maintainer agreed that day to build it on one branch, `refactor/m14-big-file-split`, as one PR into `main` that the maintainer reviews whole, and that lands as a merge commit ([its plan](../plans/m14-big-file-split.md#one-branch-one-pull-request)). Nothing else was being built on `main`, and the limits of [ADR 0032](0032-size-and-complexity-limits.md) and the splits are easier to judge together. The parallel-work rule (decision 5) and the release round (decision 9) still apply to it. M11 Pure kernel core is then the first milestone on this workflow, and the review of how it went follows M11.

Rules: `tool.delivery-exempt-0-3`

### Amended 2026-12-16: commits after the verification

A code PR into `main` is often verified days before it merges. By then `main` has usually moved, and a PR that adds rules-registry events may have to date them by the day it merges, which it can only know on that day. Decision 7 as written names one exception, a sync of `main` into a milestone branch, so any other commit after the verification needs a new one. Yet it lets a PR merge at its verified head after `main` has moved, with no check run on the PR and the new `main` together.

- **A clean merge of `main` keeps the verification.** A merge commit of `main` into the PR's branch, made after the verification, keeps it once every check is green on the new head, if the merge is clean: its files are exactly what `git merge-tree` writes for its two parents, with no conflicts and no hand edits, the test a sync gets (decision 8). Someone other than the author runs the test. A rebase or a force-push isn't covered and needs a new verification. A clean merge can't rule out a change on `main` that breaks the PR without a conflict, and no release round stands behind a PR into `main` as one does behind a sync, but every check runs again on the merged head.
- **A date-only commit gets a narrow check, not a new verification.** It changes nothing but the `date` of rules-registry events the PR itself added, and the generated rules README. It sets those dates to the UTC day the PR merges; which events carry that day is for the plan or the PR body to say.
- **One narrow check, on the head being merged.** Someone other than the author walks the PR branch's own commits from the verified head to the head being merged (`git log --first-parent`). Each one is either a clean merge of `main`, whose second parent is a commit on `main`, or a date-only commit, judged against its own first parent. On the head being merged, every event the plan or body says carries the merge day is dated the UTC day of the merge, and every check is green. The check holds for a merge on that day only: if the merge slips past midnight UTC, the dates are set again and the check runs again. A merge of `main` that conflicts, in the generated rules README too, isn't clean and needs a new verification, as does any other commit.
- **The PR merges at the head being merged** (`--match-head-commit <sha>`). Before the merge, a comment on the PR names the verified head, the head being merged, and that the narrow check passed.
- **The maintainer's word reaches a later head.** On a PR the maintainer reviews, the word given at one head covers a later head that differs from it only by clean merges of `main` and date-only commits that passed the narrow check. The PR comment then also names the head the word was given at. Any other commit after the word goes back to the maintainer. This concerns the review of a PR only, not gate 3, tags, releases or `steward-override`.
- **Scope.** This covers code PRs into `main` that merge once this amendment is on `main`, whenever they were verified. For task PRs into a milestone branch, how rule events are dated, and whether these exceptions apply, is decided before the first task PR that adds rule events merges into a milestone branch; until then any commit after their verification needs a new one, the sync of decision 8 aside. Backports into `release/0.N` keep the current rule: any commit after their verification needs a new one.

Corrected 2026-12-16: the narrow check first said that every date the date-only commits set equals the UTC day of the merge, and that a PR whose plan or body says events carry the merge day, with no date-only commit for that day, doesn't pass. That asked for more than the decision, which needs only the right dates on the head being merged: a PR that merges on the day of its verification, after a clean merge of `main`, already has them with no date-only commit. The last sentence of the *Scope* point was also made a full sentence, with the same meaning.

Rules: `tool.code-pr-verification`, `tool.verification-clean-merge`, `tool.verification-date-only`, `tool.verification-narrow-check`, `tool.review-later-head`

## Settings

The maintainer made these settings changes before this ADR merged. No milestone branch is cut without all of them.

1. **`main`'s ruleset:** merge commits allowed, linear history off. Before, it allowed squash only and required linear history.
2. **The repo setting "Allow merge commits":** on.
3. **Two new rulesets on `milestone/*`:** `milestone/*`, with no bypass: PR required, no force-push, `main`'s required checks (not enforced when a branch is created), squash and merge commits both allowed. `milestone/* deletion`: deletion blocked, with an admin bypass, and no other rule.

## Consequences

- **`next` carries only finished milestones,** plus fixes and chores, once the work exempt under decision 11 has landed, so a `next` version never ships half a feature.
- **`main`'s history changes shape.** Milestones land as merge commits; `git log --first-parent` gives the old one-line-per-change view.
- **A milestone costs more to run:** daily syncs, a release round and a third gate. A one-task milestone pays the same.
- **Parallel work is planned, not discovered.** Two milestones that restructure the same package run one after the other, which can delay the second.
- **Fixes never wait on a milestone,** but a branch can sit behind `main` for up to a day.
- **The rules stop at this repo.** `isoloop/web` keeps its branch model; a milestone's web PRs stay unmerged until the landing and a `next` version from `main`.

## Alternatives considered

- **Task PRs straight to `main`, as today.** A `next` cut for one milestone ships the other milestones' half-built work.
- **One public board for everything.** Open source suits it, but requests before gate 1 are unreviewed: it would publish them, and could leak private material or security reports.
- **Squash the milestone into one commit on `main`.** Bisect couldn't reach the task that broke something, and one commit would hold a dozen reviewed changes.
- **Accept an unplanned restructuring overlap once.** The conflict it causes costs the same whether it was accepted or not, so it goes to the maintainer.
- **Fixes on the milestone branch that found them.** `main` and the other branches would wait for the landing to get them.
