# Contributing

Isoloop is a pnpm monorepo. The tools, and the rules around them, are in [ADR 0009](docs/adr/0009-toolchain.md); this page is the practical part.

## Setup

1. **Node 26**, from `.nvmrc`. With [nvm](https://github.com/nvm-sh/nvm): `nvm install` in the repo root.
2. **pnpm 12, the standalone install.** Node 25 and later don't bundle corepack, and the repo doesn't use it. `packageManager` in `package.json` pins the version:

   ```sh
   curl -fsSL https://get.pnpm.io/install.sh | env PNPM_VERSION=12.16.1 sh -
   ```

   Later, `pnpm self-update` keeps it on the pinned version.
3. **Dependencies and browsers:**

   ```sh
   pnpm install
   pnpm test:install-browsers   # Chromium, Firefox and WebKit for Playwright
   ```

   Playwright may ask for system libraries the first time; `pnpm exec playwright install-deps` installs them (needs sudo).

4. **Run an example:** the examples live in [isoloop/web](https://github.com/isoloop/web), which installs the `@isoloop` packages from npm. Here, `pnpm e2e` runs the E2E suites against the harness.

Nothing has to be built first. Each package's `exports` has an `@isoloop/source` condition pointing at `src`, so type checking, lint, tests and the E2E harness all read the source.

## Scripts

Tools are only called through these root scripts, never as binaries ([ADR 0009](docs/adr/0009-toolchain.md#rules), rule 1). CI runs the same ones.

| Script | What it does |
| --- | --- |
| `pnpm check` | Format check, lint, limits, typecheck and unit tests. Run it before pushing. |
| `pnpm format` / `pnpm format:check` | oxfmt. Markdown isn't formatted. |
| `pnpm lint` | oxlint, type-aware. Every rule is an error or off. |
| `pnpm limits` | Whether the code listed as over the size and complexity limits is at or under its ceilings ([below](#rules-worth-knowing)). `--record` writes the list again after a change; `--growth <commit>` compares it with an earlier commit's. |
| `pnpm docs:check` | The docs rules `docs/writing.md` marks (checked), and `docs/guide/map.json`'s coverage of the built `.d.ts` (run `pnpm build` first). `--guides` checks only the guides (their Markdown and their type-checked fences), as the PR hook does. A guide naming a removed export fails the API check instead. |
| `pnpm rules:check` / `pnpm rules:build` | The rules registry in `.archeion/rules/` ([ADR 0026](docs/adr/0026-rules-registry.md)), run by [Archeion](https://github.com/sabbz-dev/archeion) (`@sabbz/archeion`, a dev tool only): `rules:check` validates it, the ADRs' `Rules:` lines and the generated `.archeion/rules/README.md`, and CI runs it; `rules:build` writes that README and the board to `.archeion/web/` (gitignored). |
| `pnpm rules:board` | Serves the rules board on localhost (port 2724, or the next free one), rebuilt when a rule or an ADR changes. The theme is `.archeion/theme.json`. |
| `pnpm rules:ship <version>` | Run in a version PR: each rule whose `target` is that version becomes `active`, with `since` and a `shipped` event. `pnpm rules:ship <version> --dry` lists them without writing. |
| `pnpm typecheck` | TypeScript 7, `tsc --noEmit` in every package and for the root config and e2e files. |
| `pnpm test` | Vitest: `protocol` and `bus` in Node; `dom`, `host` and `runtime` in Chromium; the bus worker and its storage (`*.browser.test.ts`) in Chromium, Firefox and WebKit. `test:node` and `test:browser` run each half. Two switches, both off by default, change the browser projects for a run by hand: `ISOLOOP_ENGINES=firefox` runs them in the engines it names, and `ISOLOOP_LONG_WAITS=1` gives waits and tests that set no limit of their own more time: 10 seconds for `vi.waitFor`, `vi.waitUntil` and `expect.poll`, and 60 seconds for a test. A limit written in a test stays as it is. A run with longer waits is for finding order and timing faults when many files run at once. Such faults rarely show on a quiet machine, so start two runs of the `host` project at the same time. A pass there shows nothing: a delay that fails a normal run can pass, so only a normal run counts. For example, `ISOLOOP_ENGINES=firefox pnpm vitest run --project host --no-file-parallelism` runs the host's tests in Firefox, one file at a time. |
| `pnpm e2e` | Playwright against the E2E harness and isolate servers in all three engines. `pnpm e2e --project=webkit` runs one. |
| `pnpm bench` | Node micro-benches (`bench/**/*.bench.ts`, e.g. the log engine), kept out of `pnpm test`. |
| `pnpm bench:click-to-paint` / `pnpm bench:throughput` / `pnpm bench:memory` | Playwright benches in the browser: click-to-paint latency in all three engines, bus throughput and memory per idle isolate in Chromium. Report only; results go to `bench-results/`. |
| `pnpm bench:codec` | The codec evaluation (`bench/codec`, [investigation](docs/investigations/codec.md)) in all three engines: our codec against MessagePack, CBOR and JSON. Report only, in the log. `pnpm bench` runs its Node half, with bundle sizes. |
| `pnpm bench:bundle` | After `pnpm build`: what each import adds to an app, through Vite's own build. Each library entry's import-time code, seven app bundles and the four scripts are checked against `bench/bundle-size/budgets.json`, and every script must be in its package's `sideEffects`. `--record` measures again, resets the budgets and rewrites the [table](bench/bundle-size/README.md). CI runs it. |
| `pnpm bench:*`, the gate | Every bench, how the benchmark gate runs on bench machine 1, how to read its report and how baselines are kept: [`bench/README.md`](bench/README.md). |
| `pnpm test:install-browsers` | Installs Chromium, Firefox and WebKit for Playwright. |
| `pnpm build` | tsdown for the packages, Vite for the E2E harness and the bench apps. |

The runnable examples (basic, the dashboards) live in [isoloop/web](https://github.com/isoloop/web), where `pnpm --filter basic dev` starts the smallest one.

There are no git hooks. CI is the only gate.

## Repo layout

Plain pnpm workspaces: `protocol`, `dom`, `host`, `runtime`, `bus`, `codec`, `react`, `preact`, `vite`, `cli` (published as `isoloop`), and the experimental `balancer`, `devtools`, `webmcp` and `federation`. A package arrives with its milestone ([plans](docs/plans/README.md)).

```text
packages/  protocol · dom · host · runtime · bus · codec · react · preact · vite · balancer · cli · webmcp · devtools · federation
e2e/       Playwright suites, their harness page and the isolates they spawn
docs/      rfcs · design · adr · plans · guide · diagrams · investigations · posts · history
bench/     click-to-paint, throughput, memory, pools, visual pools, codec, freeze
```

The examples (basic and the dashboards) and the website live in [isoloop/web](https://github.com/isoloop/web), served at [isoloop.dev](https://isoloop.dev/).

## CI

`.github/workflows/ci.yml` runs on every PR, on pushes to `main`, the current `release/0.N` branch and `milestone/*` (`check` and `cli-node24` only there), nightly, and inside a [release](#releases)'s dry run and stage run:

- **`check`:** format check, lint, the size and complexity limits, typecheck, `test:node` and build, then `check-exports`, `docs:check` and the bundle guard (`pnpm bench:bundle`) on the built packages.
- **`cli-node24`:** the CLI's tests, then the built CLI (`--version`, `contracts export`, `skill add`) on Node 24, which the `isoloop` package supports beside Node 26.
- **After `check` passes, in parallel:**
  - **`browser`:** `test:browser`, in Chromium, plus Firefox and WebKit for the bus.
  - **`e2e`:** `pnpm e2e` once per engine (Chromium, Firefox, WebKit).
  - **`bench`:** both Playwright benches and the codec bench. Report only, with no threshold; the numbers are in the job log and the `bench-results` artifact.

**A docs-only PR** changes only files under `docs/`, `.changeset/` or `.claude/`, or files ending in `.md`. It still runs `check` in full, while `cli-node24`, `browser`, `e2e` and `bench` report success without running their steps. A PR that changes any other file runs everything.

**The nightly** (`.github/workflows/nightly.yml`) runs every job on `main` at 03:00 UTC, unless `main` has no commits since the last green nightly. A failed nightly opens an issue labelled `nightly-failure`, or comments on the open one, with the failed jobs and the commits since the last green run. The next green nightly closes it.

The jobs that need browsers install them through `.github/actions/install-browsers`. It retries a stalled install (each attempt has a 5-minute limit) and caches the browser binaries per Playwright version. Each of those jobs has a 30-minute limit. If a job still hangs, cancel the run and re-run the failed jobs.

## Editors

VS Code picks up `.vscode/`: the oxc extension formats and lints, and the TypeScript 7 extension uses the workspace's TypeScript. Accept the recommended extensions when asked.

Other editors need three things:

- **TypeScript 7 from the workspace** (`node_modules/typescript`), not a bundled TypeScript 5 or 6. TS 7 ships no `tsserver.js`, so tooling that looks for it won't find it; use your editor's TypeScript 7 language-server support.
- **oxlint and oxfmt language servers:** `pnpm exec oxlint --lsp` and `pnpm exec oxfmt --lsp`, which read `.oxlintrc.json` and `.oxfmtrc.json` from the root.
- **Format on save with oxfmt**, so `pnpm format:check` stays clean.

## Rules worth knowing

- **Every export of a published package has an explicit type** (`isolatedDeclarations`), so a body change can never change the published `.d.ts` by accident. Private packages (examples, e2e) use normal inference.
- **Dependency rules are lint errors.** Each package may only import the `@isoloop/*` packages the [system design](docs/design/system-design.md#2-packages-and-dependency-rules) allows; `bus` and `protocol` compile without DOM types.
- **Source layout** ([ADR 0021](docs/adr/0021-source-layout-and-entry-points.md)):
  - **The top of a package's `src/`** holds only its entries (what `exports`, `bin` and the build point at) and tests named after them.
  - **Everything else** lives in one level of folders named for a concept from the system design, never by kind (`utils`, `types`).
  - **`index.ts`** is only ever an entry.
  - **Tests** sit next to the code they test. `src/__fixtures__/` holds the files they load by URL, and `test/` the helpers they import.
  - **Pure modules in `packages/host`** make decisions and leave workers, ports, timers, clocks and the DOM to the code that calls them. Each is listed in `packages/host/tsconfig.pure.json`, says so in a comment (`Pure: listed in packages/host/tsconfig.pure.json`), and takes values only from listed files; types may come from anywhere, with `import type`. A test that needs only these modules can be a `*.node.test.ts`, which runs in Node (the Vitest project `host-node`) and not in a browser. `pnpm typecheck` checks the listed files without the browser's types (`scripts/pure/`, which also has the compiler options for it).
  - **Checks:** `pnpm test` checks the layout (`scripts/layout/`). oxlint fails import cycles and file names that aren't kebab-case.
- **Size and complexity limits** ([ADR 0032](docs/adr/0032-size-and-complexity-limits.md)), without blank and comment-only lines: 500 lines a file (800 for tests, benches and fixtures), 200 a function (none in tests), complexity 20, nesting depth 4. No comment may turn these four rules off, and a disable comment names its rules.
  - **When you reach one,** split the file along a seam: a part with its own state or its own job.
  - **Code that was already over** is listed in `scripts/limits/baseline.json` and may grow by 5% in lines and 2 in complexity, once. When a listed figure falls, run `pnpm limits --record` and commit the list. The command writes the figures; never edit one by hand. Only a `"reason"` is typed in. On a milestone's task branch, name the milestone's: `pnpm limits --record origin/milestone/<name>`.
  - **More than that needs the maintainer:** run `pnpm limits --record`, say why in the PR, and the maintainer adds the `limits-raised` label. It counts only in the event that adds it, so it's added after every other label, and again after a push.
  - **Code that is meant to stay over** gets a `"reason"` on its line in the list.
- **New web APIs:** a PR that starts using one links its [Baseline](https://web.dev/baseline) status. The target is Baseline "widely available" ([ADR 0009](docs/adr/0009-toolchain.md#rules), rule 7).
- **Versions are pinned exactly** in the `catalog:` of `pnpm-workspace.yaml`, and pnpm refuses releases younger than 3 days. Dependabot sends one grouped PR a week.

## Branches, PRs and changesets

- **Branches** are `<type>/<slug>`: `feature/`, `fix/`, `chore/` or `docs/`. Milestone tasks lead with the milestone, e.g. `feature/m1-supervisor`. A milestone's work collects on its own branch, `milestone/m<N>[-<phase>]-<slug>` with no second slash, and its task branches target that branch, not `main` ([ADR 0029](docs/adr/0029-delivery-workflow.md)).
- **Every change reaches `main` through a PR**, docs included, squash-merged on GitHub once CI is green (`gh pr merge --squash`). Rulesets on `main` and on `milestone/*` require the PR; squash is the convention. A code PR also needs independent verification at its head commit, and merges at that commit (`--match-head-commit <sha>`); a sync of `main` into a milestone branch that merges without conflicts doesn't, since its code was verified on `main`. On a code PR into `main`, clean merges of `main` and commits that only set the PR's own rule-event dates to its merge day keep the verification, and the maintainer's review given at an earlier head, after a narrow check by someone other than the author ([ADR 0029](docs/adr/0029-delivery-workflow.md#amended-2026-12-16-commits-after-the-verification)). Three kinds of PR use a merge commit instead of a squash: a sync of `main` into a milestone branch (daily, and on any day another milestone lands); the `chore/` PR that resolves a sync's conflicts, whose head is the merge of `main` with the resolution and which is verified on the resolution; and a milestone branch landing on `main` after its release round. Fixes go to `main` first and reach milestone branches through the syncs. The PR title becomes the commit title, so it carries the matching conventional prefix: `feat:`, `fix:`, `chore:` or `docs:`.
- **Changesets** record every change to a published package: run `pnpm changeset` and pick the packages and the bump. CI fails a PR that changes `packages/*` without one; an internal-only change (tests, CI, refactors that leave the published `.d.ts` alone) takes the `no-changeset` label instead. Every `@isoloop/*` package is in one fixed group, so they share a version ([ADR 0011](docs/adr/0011-dom-package.md)).
- **Site impact** closes every PR description: `Site impact: none`, `update needed` or `done in web#N` (the template has it). CI checks the line. "Update needed" means the change is user-visible, so the website follows ([`AGENTS.md`](AGENTS.md), definition of done).
- **The API check** builds the packages on the PR and on its base and compares what their entry points export. It follows each name to the declaration it means, so moving a type to another file isn't a change, and changing a private type that an export uses is. A public change needs a changeset of at least `minor`, TSDoc or `docs/guide` updated, and a Site impact other than `none`. Mark an export `@internal` to keep it out; a type that a public export uses is compared whatever its tag. A clean sync of `main` into a milestone branch needs none of the three, since its changes passed the check on `main`.
- **Docs** change in the same PR as the code. How to write them is [`docs/writing.md`](docs/writing.md); which guide covers which code is [`docs/guide/map.json`](docs/guide/map.json); the steps for a change, and for adding or removing a guide, are in the `docs` skill (`.claude/skills/docs/SKILL.md`). `pnpm docs:check` checks both in CI.
- **The steward check (`.github/workflows/steward.yml`)** runs the site steward's review ([`isoloop/web` ADR 0004](https://github.com/isoloop/web/blob/main/docs/adr/0004-publishing-and-governance.md) decision 6) on every PR: it reviews the change against the code and the rules, posts one comment that it updates on each push, and fails on must-fix findings. The rules it applies come from the base branch, never from the PR. Drafts, Dependabot and PRs from forks are skipped. The maintainer can set the `steward-override` label to skip it. It needs one repository secret, set by the maintainer and named in the header of `.github/workflows/steward.yml`. Until it's set, the check passes with a "steward not configured" notice. A clean sync of `main` into a milestone branch passes without a review, since each change in it was reviewed on `main`. A change of base reruns the steward, so the PR is reviewed against its new base. Label changes other than `steward-override` and `maintainer-approved`, and edits that leave the base alone, don't rerun the review: the check repeats the last verdict on that head commit, and fails when there is none or it can't be found in time.
- **A sync of `main` into a milestone branch** is told from git, never from its name, title or labels: its base is a `milestone/<name>` branch, and its head is a commit on `main`, or a merge commit whose first parent is on the milestone branch and whose second is on `main`. The API check, the rules pairing (`.github/workflows/rules.yml`), the limits check (`.github/workflows/limits.yml`) and the steward check run `main`'s copy of `scripts/ci/sync-check.ts` for it, so a PR can't change the script it's judged by.
  - **A clean sync** has the files `git merge-tree` writes for the two parents: no conflicts, no hand edits. The API check asks it for nothing, the rules pairing treats it as labelled `no-rules` and `rules-moved`, the limits check compares nothing, and the steward passes it without a review.
  - **A sync with conflicts:** first sync `main` up to the last commit that merges cleanly, which passes as a clean sync. Then open a `chore/` PR that merges the rest, with the conflicting commit or commits. It's judged on the resolution: everything in it that differs from what git's merge writes by itself (`git show --remerge-diff`). The steward reviews only that, with git's conflict list, and fails a resolved binary file that is neither side's version. A merge that commits conflict markers is refused too. In each file the merge changes, the check counts the opening and closing marker lines and refuses the merge when both occur more often than in the versions of that file the two sides held. This catches a merge committed with its markers by mistake. It doesn't stop a deliberate edit, which can keep the counts level: the review of the resolution, independent verification and the maintainer's reading before `sync-resolved` cover that. A file that holds marker lines on purpose, a test fixture for instance, is refused when the merge adds to them: keeping the same marker block from both sides, or adding a new file that holds markers. Take one side's version of that file in the merge and make the rest of the change in its own PR. The other way is the maintainer's `steward-override`, which skips the steward's review of the resolution and leaves the API check and the rules pairing to judge the whole PR as usual. The PR needs independent verification at its head, then the maintainer's `sync-resolved` label. With it, the API check asks the PR for nothing, the resolution's own API changes included, so the maintainer reads the resolution for them first. The rules pairing is waived too, unless the resolution touches `docs/adr/` or `.archeion/`. The limits check compares nothing either, so the maintainer also reads what the resolution changes in `scripts/limits/`. The label counts only in the event that adds it: add `sync-resolved` last and by itself, after every other label and after reading the steward's comment, since any later label, edit or push runs the checks without it. Removing it runs them again without it too. For a new head, remove the label and add it again. It merges with a merge commit, never squashed.

### Releases

Previews (`x.y.z-next.N`, dist-tag `next`) and releases (`x.y.z`, dist-tag `latest`) go out the same way, through the *Release* workflow (`.github/workflows/release.yml`). It's started by hand, and it only ever stages: nothing is on npm until the maintainer approves it there with 2FA. Each stage and finish run needs the maintainer's word for that release.

1. **Version, as a PR.** On a branch, run `pnpm release:version`; for a release, `pnpm changeset pre exit` first. It bumps every package to the shared version, writes each package's `CHANGELOG.md` section and, in pre mode, records the changesets under `.changeset/pre/` so the next run doesn't repeat them. Open a PR (`chore: version <version>`) and merge it on green. It needs no `no-changeset` label: the changeset check sees from the diff that it only consumes changesets (added or deleted `.changeset/*.md`, `.changeset/pre/`, `.changeset/pre.json`, `version` in `packages/*/package.json`, `packages/*/CHANGELOG.md`). Anything else in the diff, and the normal check runs. A hand-written text for the GitHub Release goes in `.github/releases/<version>.md`, merged before the stage; without one the notes come from the changelogs.
2. **Dry run.** Run *Release* with mode `dry-run` (the default). It reports what would stop a stage, runs the full CI, builds the tarballs, and shows their shasums and the notes. It has no npm token, so it doesn't exercise trusted publishing.
3. **Stage.** Before each minor, the maintainer checks in the browser that every package has exactly one trust entry; a mismatch stops the stage ([ADR 0019](docs/adr/0019-versioning-and-releases.md#6-tags-and-github-releases), decision 6, *Trust entries*). Run *Release* on `main` (or on the release branch, below) with mode `stage`. It refuses mixed versions, a preview outside pre mode, a release in pre mode, a version already on npm and anything older than npm's `latest`. It then runs the full CI, builds without caches or a token, and stages those tarballs from the GitHub environment `npm`. Note the run's id.
   - **If it staged only some:** approve nothing, reject what was staged, then use *Re-run failed jobs*, which stages the same tarballs. Never *Re-run all jobs*, which builds new ones. Never skip an "already staged" error.
4. **Approve, on npmjs.com.** The stage job's summary is the checklist. Nothing is approved until all of it is staged, validated and matches the version and shasums. Then approve in this order: protocol, codec, dom, vite → bus, runtime → host, react, preact → balancer, devtools, webmcp, federation, `isoloop`. A problem before the first approval means reject all. After it, finish the set and fix forward.
5. **Finish.** Run it on the stage's branch with mode `finish` and the stage run's id. It checks every package on npm (version, dist-tag, that run's shasums, and provenance naming the workflow, ref, commit and run). Then it creates the annotated tag `v<version>` on that commit and, for a release, the GitHub Release. It's safe to re-run. No workflow change merges between a stage and its finish, since the tag can't be created after one.
6. **Back to previews, after a release.** Once a release's finish is green, open a PR (`chore: enter pre mode next`) with `pnpm changeset pre enter next`, so step 1 makes previews (`x.y.z-next.N`) again until the next `pre exit`.

Don't push `v*` tags, and don't use `changeset publish` or `changeset tag`. A tag starts no workflow. A patch of an older line isn't supported: the stage refuses it. A patch to the current latest, while `main` is on the next minor, comes from that minor's `release/<major>.<minor>` branch ([ADR 0019](docs/adr/0019-versioning-and-releases.md), decision 5). The branch always exists: it's cut at `v<major>.<minor>.0` when the minor ships (`release/0.2` now). A fix merges on `main` first, then reaches the branch as a cherry-pick, or redone by hand where the pick doesn't apply, in a PR that links the `main` PR. Fixes collect there; a patch ships only when the maintainer stages it from the branch. The workflow and `scripts/release/rules.ts` (`RELEASE_BRANCHES`) admit `main` and that one branch by exact name, never a pattern; the GitHub environment `npm` lists the same names, and the branch gets a ruleset like `main`'s. Such a branch stages `x.y.z` of its own line only. Its copy of `.github/workflows` must match `main`'s when it finishes, so a workflow change on `main` is backported before that. Pages isn't part of a release: `pages.yml` is run by hand.

`pnpm release:status` shows what the next version step would do.

**Cutting a release branch.** When a minor ships and `release/0.N` is cut from its `v0.N.0` tag, the old name must move everywhere it is the current branch. In one PR on `main`, replace it in:

- `RELEASE_BRANCHES` in `scripts/release/rules.ts`, and its tests (`rules.test.ts`, `finish.test.ts`, `workflow.test.ts`);
- the stage and finish `if:` conditions, the header comment and the `mode` input description in `.github/workflows/release.yml`;
- the push filter and the header comment in `.github/workflows/ci.yml`;
- the "`release/0.N` now" mentions in `AGENTS.md` (§ Branches) and in this section;
- `values` of `ver.release-branch-admitted` in `.archeion/rules/versioning.json`, then `pnpm rules:build`.

The same change then reaches the new branch as a cherry-pick, so its copy of the workflows and `RELEASE_BRANCHES` agree with `main`'s. The repository settings are the maintainer's. The stage refuses when the `npm` environment lists a branch the code doesn't know, so a name leaves the environment before the code drops it and joins after the code adds it:

1. add a ruleset for the new branch, like `main`'s, and remove the old branch from the `npm` environment's branch policy, before the PR merges;
2. merge the PR and cherry-pick it onto the new branch;
3. add the new branch to the `npm` environment's branch policy;
4. remove the old branch's ruleset, then delete the old branch.

Between steps 1 and 3 only `main` can stage: the old branch has left the `npm` environment and the new one hasn't joined it. A patch that has to ship waits for step 3.

**Adding a package.** npm's trusted publishing can't create a package, so a new `@isoloop/*` package is on npm before its first release. During a release, a 404 from npm always means one of these steps was missed: the release check and the stage refuse it by name.

1. **The one exception to releasing through *Release*:** the placeholder below ([ADR 0019](docs/adr/0019-versioning-and-releases.md#6-tags-and-github-releases), decision 6, *A new package*).
2. **The placeholder:** an empty `0.0.0` (a `package.json` and a README, no code), staged by hand by the maintainer and approved with 2FA on npmjs.com, under account settings > Staged Packages. Then `0.0.0` and `0.0.0-stage` are deprecated.
3. **The lists:** the package goes in `APPROVAL_ORDER` in `scripts/release/rules.ts`, in the group after everything it depends on. Its trust entry comes later (step 4).
4. **The trust entry** (`release.yml`, environment `npm`, stage publish only) is added only after the version PR is merged and the dry run is green, in the browser, by the maintainer, who notes the entry's id and the time it was added (UTC). A new entry expires unless its first successful publish happens within 2 days; npm's docs give no expiry for a validated entry; an expired entry can't be used or edited ([npm docs](https://docs.npmjs.com/trusted-publishers#trusted-publisher-configuration-expiry)). So the stage is approved within 48 hours of the entry's recorded add time.
5. **If the entry expires,** the maintainer deletes it in the browser, then adds a new one, and checks that the package shows exactly one entry.

Who may change a trust entry, and when, is in [ADR 0019](docs/adr/0019-versioning-and-releases.md#6-tags-and-github-releases), decision 6, *Trust entries*.

**A breaking change ships with a codemod** ([ADR 0019](docs/adr/0019-versioning-and-releases.md), decision 10). A breaking change to a stable API (the exports the API check compares, minus `@internal`) starts its changeset summary with `breaking:`, whether it changes their types or only what they do, and the changelog entry links the codemod. The same PR adds the codemod, which users run as `npx isoloop migrate`:

- **The step** is `packages/cli/src/migrate/<version>/step.ts`, for the release the change ships in (`0.2`), listed in `STEPS` in `packages/cli/src/migrate/steps.ts`. It reads each file's tree through the parser interface (`migrate/parser.ts`, never `oxc-parser` directly) and returns text edits at source positions, so a user's formatting stays. Code it can't rewrite safely, such as a variable where it expects an object literal, gets a flag: a `// isoloop-migrate:` comment above it. A behaviour change with no syntax to rewrite gets flags and a migration section in the guide.
- **The fixtures** are pairs in `packages/cli/src/migrate/<version>/fixtures/`: `<case>.before.ts` (or `.tsx`, `.js`…) and `<case>.after.ts`, byte for byte. Cover what it rewrites and what it must leave alone or flag. `steps.test.ts` runs every pair, and runs the step again on each after file, which must change nothing. Fixtures aren't compiled, linted or formatted.
- **The gate:** the changeset check fails a `breaking:` changeset unless the PR adds or changes a `*.before.*` fixture under the release's folder, with or without the `no-changeset` label. The release is the one the branch's version leads to: `0.2` from `0.1.x` or `0.2.0-next.N`. The one exception is the removal below.
- **A removal whose codemod already shipped:** when a deprecation ends and an earlier release's step already rewrites the removed shape, the removal goes in its own PR, which adds no codemod and holds no other breaking change. Every `breaking:` changeset on it gives the `isoloop migrate <version>` command for an earlier release, such as `npx isoloop@latest migrate 0.2 --from 0.1 --write`, and that release's `step.ts` is on the base branch and still there on the PR. The maintainer checks that the step covers the removal and labels the PR `codemod-shipped`; the check then passes without fixtures. The label stays through later pushes, so a commit after it goes back to the maintainer. A PR with the label and no `breaking:` changeset fails.

**No majors before 1.0.** While the packages are below 1.0.0, the changeset check fails a PR whose changesets ask for a `major` bump: on 0.x a breaking change is a minor. 1.0 starts only on a PR labelled `release-1.0`, which lets the major through.
- **Decisions** made along the way become [ADRs](docs/adr/README.md). [Would like](docs/would-like.md) holds ideas deferred or to explore, not planned; [Should do](docs/should-do.md) holds committed work waiting on a package or milestone.

The full conventions are in the [plans index](docs/plans/README.md#conventions).
