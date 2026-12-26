# ADR 0032: Size and complexity limits

- **Status:** Accepted (2026-12-26, proposed the same day, #791)
- **Date:** 2026-12-26
- **Amends:** [ADR 0021](0021-source-layout-and-entry-points.md#alternatives-considered), which rejected a line cap.
- **Builds on:** [ADR 0009](0009-toolchain.md#rules) rule 5 (every lint rule is an error or off; others are added by name), and the bundle budgets of ADR 0021, decision 7 (a recorded size plus 5%), and the sync of [ADR 0029](0029-delivery-workflow.md), decision 8.
- **Plan:** [M14 Big-file split](../plans/m14-big-file-split.md).

## Context

ADR 0021 rejected a line cap: "Splits should follow seams, not a number." It left four files over 1,200 lines and said each would be split along its seams later. Nothing said when. A month later `broker.ts` in `@isoloop/bus` had gone from 1,564 lines to 2,148, and `kernel.ts` in `@isoloop/host` from 2,010 to 2,366, a feature at a time. (These count every line. The limits below leave out blank lines and comments, which gives 1,626 and 1,614.) No single PR made them too big, so no review stopped it.

M14 Big-file split splits the large files outside the host, and M11 Pure kernel core the host's. Without a limit, both would be needed again.

What makes a limit hard to add now:

- **Much of the code is over any useful limit today.** Fixes to it can't wait for its split.
- **A number can force a bad split.** In a trial, `createWatches` (394 lines) split along its seams gave functions of 166, 120 and 115 lines and added 270 B to its bundle. Split again until every function was under 100 lines, it added 458 B. The bundle had 185 B left in its budget.
- **oxlint counts nested functions in the function around them.** This repo builds its larger parts as factories, a function that holds its state and returns smaller functions, so a factory is long even when nothing in it is.

## Decision

### 1. Four limits, as lint errors

Line counts leave out blank lines and lines that are only comments.

| What | Limit | oxlint rule |
| --- | --- | --- |
| Lines in a file | 500; 800 for tests, benches and fixtures | `max-lines` |
| Lines in a function | 200; an immediately invoked function counts too | `max-lines-per-function` |
| Complexity of a function | 20; a `switch` counts once | `complexity`, variant `modified` |
| Nesting depth of a block | 4 | `max-depth` |

- **The limit says when a file is due for a split; the seam says where.** A file with no seam under the limit stays listed (decision 2), with its reason.
- **Tests and benches** are `*.test.*`, `*.spec.*`, `*.bench.*` and `*.browser-bench.*`. They have no function limit, since a `describe` holds a whole suite, and neither do the two shared suites, `packages/bus/test/engine-conformance.ts` and `packages/dom/src/testing/conformance.ts`. Fixtures (`__fixtures__/`) have one.
- **`docs/investigations/`** has no limits: it holds past experiments as they were run.
- **Every other code file git tracks is measured,** whatever an ignore file says, except the diagrams' viewer and `.mjs` scripts, the docs' fence app and the codemods' fixtures. A file oxlint skips by its name (`*.min.js`) fails the check.
- **Code outside any function has no complexity limit:** oxlint measures functions only.

Rules: `tool.size-limits`

### 2. Code already over a limit is listed, with a ceiling

`scripts/limits/baseline.json` has one line for each file with something over a limit: its figures for each rule, and a reason when it's meant to stay. The lint config turns a rule off for the files listed under it, and a check in CI holds them to their ceilings instead.

- **The ceiling** is the recorded figure plus 5% for lines, plus 2 for complexity, and the figure itself for depth. A fix usually fits in that; a feature usually doesn't.
- **The check fails** when a figure is above its ceiling, when something not listed is over a limit, and when a listed figure has fallen by 5% or more, or to the limit, and wasn't recorded again.
- **`pnpm limits --record`** writes the list. It lowers a figure that fell. A figure that rose within its ceiling keeps its old record, so the room is there once and doesn't grow. A figure recorded above its ceiling, with the label, starts with new room.
- **`pnpm limits --record` writes the figures, never a hand.** Only a reason is typed in. The check refuses a recorded figure that isn't over its limit. It can't tell a figure lowered by hand from one whose room a fix has used: both are recorded below what is measured. A figure lowered that way gives up its room, at most 5% of its lines or 2 of its complexity, and that much can pay for new code over a limit in the same package (decision 3). New code can be listed low the same way: a file of 526 lines at 501, a complexity of 23 at 21. This holds for each figure, so it adds up: a file of 1,000 lines listed at 953 pays for 47 new files of 526 lines listed at 501. All of it shows in the PR's diff of the list, and running `pnpm limits --record` on the PR's head puts back the measured figure, or the base's where room was used, so review catches it.
- **It runs on every PR and on pushes,** in the `check` job after the lint. It measures with the limits in its own script, so a change to the lint config doesn't loosen it. It calls oxlint itself, with a config of its own, so swapping the linter means rewriting this script too. It lists the items per package in the job's summary.

Rules: `tool.size-ceilings`

### 3. Growth needs the maintainer

On a PR, the recorded figures are compared with the base branch's, for each package and rule. When **the total over the limit** or **the largest figure** rises, the PR needs the maintainer's `limits-raised` label.

- **Only those two figures are compared.** A new item or a higher figure passes without the label when the same PR lowers the package's total for that rule by at least as much, and the new figure isn't the package's largest. That lets a split pass: a function of 394 lines split into two of 260 and 250 lists two items instead of one, and the total over the limit goes from 194 to 110. It also lets a PR add new code over a limit next to a larger reduction in the same package. The PR's diff of the list shows the new line, and review judges it.
- **A package** is a folder under `packages/`; for other code it's the top-level folder (`scripts`, `bench`).
- **A change to the check needs the label too:** any file in `scripts/limits/` other than the list. The comparison runs `main`'s copy of the script, so a PR can't change the script it's judged by. The workflow file still comes from the PR, and review covers it.
- **The label counts only in the event that adds it,** as `sync-resolved` does ([ADR 0029](0029-delivery-workflow.md), decision 8), so it's added last. A later push needs it again.
- **A clean sync of `main` into a milestone branch isn't compared:** each change in it was compared on its own PR into `main`. A sync with a resolved conflict is compared like any PR until the maintainer adds `sync-resolved` ([ADR 0029](0029-delivery-workflow.md), decision 8). In the event that adds it nothing is compared, changes to the check included, so the maintainer reads what the resolution changes in `scripts/limits/` first. `limits-raised` can't be used there, since each of the two labels counts only in its own event. A milestone branch landing on `main` is compared.

Rules: `tool.size-growth`

### 4. No inline disables for these rules

The check fails on a comment that turns off one of the four rules, in oxlint's form or ESLint's, and on one that names no rule and so turns off all of them. A disable would take the code out of the count, where the list keeps its size in view.

Rules: `tool.size-no-disables`

## Consequences

- **New code stays within the limits,** and a file that nears one gets split while it's still small.
- **Listed code can still be fixed,** without a label, until its room is used. A feature in a listed file usually needs a split first, or the maintainer's label.
- **Two PRs can pass and exceed a ceiling together.** Each fits in the room on its own, and both are green. The check on the push to `main` then fails and shows it, and the next PR splits the code or records it with the label. Falls add up too: `main` cuts 30 of a file's 1,000 listed lines, a milestone branch cuts another 30, and a clean sync then fails with 940 lines against 1,000. Record the branch's own cut on the milestone branch first, then sync.
- **An oxlint upgrade can change the counts.** The PR that upgrades it records them again, and needs the label when a total or a largest figure rises. A message the check can't read fails it.
- **The list needs upkeep:** a PR that shrinks listed code runs `pnpm limits --record`. The list has one line per file, so two PRs rarely conflict on it.
- **Complexity stays high in places.** The broker's group delivery, the balancer's `report` and the wire checks are one dense piece each. Moving them to another file doesn't lower the number, so they stay listed.
- **A limit measures size, not clarity.** Review still judges whether a split follows a seam.

## Alternatives considered

- **No limit, as ADR 0021 had it.** `broker.ts` and `kernel.ts` show what follows.
- **100 lines per function.** 31 functions are over it, against 17 at 150 and 9 at 200. Most of those between 100 and 200 are factories or views made of short functions. Splitting further isn't free either: it took the bundle of `createWatches` (above) over its budget.
- **Ceilings with no room.** Any growth would need the label. Most of last month's commits to `broker.ts` and `kernel.ts` added more lines than they removed, and so did 4 of the 7 fixes among them.
- **Authors raise a ceiling with a reason, as with bundle budgets.** Growth would then depend on each review noticing it, which is how the files got here.
- **Comparing the list item by item.** A split that turns one long function into two shorter ones that are still over would fail for adding an item.
- **Each file's ceiling in the lint config.** Every fix would change `.oxlintrc.json`, and the config would hold figures nobody reads there.
- **A check for figures lowered by hand.** It has to compare with the base's list, and across more than one PR a lowered figure and used room look the same: it failed a clean sync of `main` and a milestone's landing, where the list was right and nobody could change it.
- **Inline disables with a reason.** They hide the size, and nothing would stop the code from growing further.
- **A custom lint rule.** oxlint's JS plugins are alpha (ADR 0021, decision 8), and its own rules measure all four.
