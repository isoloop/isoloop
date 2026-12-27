# ADR 0019: Versioning and releases

- **Status:** Accepted (2026-11-17), after grilling (Q1–Q12, yes to all). Amended on 2026-11-22 for releases the maintainer approves on npm (*How a version is released* in decision 6, with the version table and decisions 5 and 7 to match); grilled the same day (Q1–Q13, yes to all). Amended on 2026-11-23 for what is supported (decision 5's branch rules and the new decision 9); grilled that day (Q1–Q13, yes to all). Its code follows each amendment's acceptance. The branch release path was built on 2026-11-24 for 0.1.1 (#420, with `release/0.1` cut from `v0.1.0`). Amended on 2026-11-24 for codemods (the new decision 10, #427); grilled that day (yes to all). Its tooling is built in 0.2, before the first breaking change lands on `main`. Amended on 2026-11-28 for standing release branches (decision 5 and the alternatives), from the branch-model grilling that day (Q1–Q6, yes to all), with `isoloop/web` taking the same model. Amended on 2026-12-07 for a new package's first publish (*A new package* in decision 6), from the maintainer's grilling that day (Q41a–i, yes to all). Amended on 2026-12-08 (accepted the same day, with [ADR 0029](0029-delivery-workflow.md)): decision 5 names the current `release/0.N` branch, not `release/0.1`. Amended on 2026-12-09 for trust entries (*Trust entries* in decision 6), from the maintainer's grillings of 2026-12-08 and 2026-12-09 (yes to all). Amended on 2026-12-23 for a removal whose codemod shipped in an earlier release (*The CI gate* in decision 10), decided by the maintainer that day. Amended on 2026-12-27 for types tagged `@internal` that a public export leads to, and for which types of `@isoloop/protocol` need a codemod (*Stable API* in decision 10).
- **Date:** 2026-11-17
- **Builds on:** [ADR 0011](0011-dom-package.md) decision 8 (one Changesets `fixed` group), [ADR 0012](0012-isolates-built-apart.md) (the isolate seam and its `[FLOOR, VERSION]` check), and the release steps of #221 (Changesets pre mode `next`, the version PR, the Prerelease workflow).
- **Plan:** [M4d](../plans/m4d-release.md), item 2's "semver policy for the protocol version vs package versions".

## Context

Until 2026-11-17 the packages were published as `0.0.0-next.<sha>`. That had two faults:

- **It didn't sort by time.** Semver compares an alphanumeric prerelease tag as text, so `0.0.0-next.800569e` sorts below the day before's `0.0.0-next.g3322248`. npm's version ordering and `^` ranges would pick the older build.
- **It was a prerelease of a `0.0.0` that would never ship,** so no range led from it to a real release.

#221 put the packages in Changesets' pre mode `next`, and #227 versioned them to `0.1.0-next.0`, published that day and tagged `v0.1.0-next.0`. Several questions were still open:
- how 0.x numbers are used once 0.1.0 is out;
- what may break in a patch, given that ADR 0012 checks only `major.minor`;
- how patches ship while `main` previews the next minor;
- what `@experimental` means across 1.0;
- how to stop an accidental 1.0;
- what to do with the old versions on npm.

This ADR records the whole scheme, so each release follows it rather than deciding again.

## Decision

### 1. Three kinds of version

| What | Scheme | Moved by |
| --- | --- | --- |
| **The library:** every `@isoloop/*` package, and the unscoped `isoloop` CLI once it exists | semver, one shared version for all of them (the Changesets `fixed` group) | a version PR, then a stage run, the maintainer's approval on npm and a `finish` run (decision 6, amended 2026-11-22) |
| **The isolate seam** (ADR 0012) | `major.minor` only: an isolate is stamped `requires: '0.1'`, and the host runs `[FLOOR, VERSION]` | `VERSION` follows the package version; `FLOOR` moves only through an ADR (ADR 0012, decision 5) |
| **Apps in `isoloop/web`** (`plant-v*`, `markets-v*`, `processor-v*`, `site-v*`) | each app's own version, independent of the library's | their tags, pushed by the maintainer |

The host ↔ worker protocol (`PROTOCOL { v, min }`) is none of these. Both ends ship in one build, so it may change in any release (ADR 0012, decision 2).

Rules: `ver.one-version`, `ver.app-versions`, `ver.protocol-unversioned`

### 2. The road to 1.0

```
0.1.0-next.0 → .1 → .2 …   npm `next`, previews of 0.1.0
0.1.0                      npm `latest`
  ├─ 0.1.1, 0.1.2 …           patches (decision 5)
  └─ 0.2.0-next.N             previews of the next minor
0.2.0, 0.3.0 … 0.9.x
1.0.0-next.N               only with the `release-1.0` label (decision 7)
1.0.0                      plain semver from here (ADR 0012, decision 5)
```

- **Previews** are Changesets pre mode `next`: `pnpm changeset pre enter next` after a release, and `pre exit` before the next one. While in pre mode, every version PR moves only the counter (`-next.N`), whatever the changesets' bump types.
- **dist-tags:** `next` points to the latest preview, and `latest` to the latest release. `latest` stays on the `0.0.0` placeholder until 0.1.0.

Rules: `ver.previews`, `ver.pre-mode-counter`

### 3. What a minor and a patch may contain on 0.x

- **A minor** may contain anything: breaking changes, and anything added to the isolate seam (`IsolateContext`, `defineIsolate`, the DOM subset, the adapter hooks).
- **A patch** may contain fixes, plus compatible additions outside the seam: the host API, `KernelConfig`, new packages.
- **Why the seam needs a minor:** ADR 0012's check compares only `major.minor`. An isolate built on a 0.1.3 that used a member added in that patch would pass the check on a 0.1.0 host, then fail with a `TypeError`.
- **The seam still only grows** between floor changes, on 0.x too (ADR 0012, decision 2). "Anything breaking" in a minor means the host API and `KernelConfig`, not the seam.
- From 1.0, plain semver: a major breaks, a minor adds (the seam included, since the check then compares majors), and a patch fixes.

Rules: `ver.minor-on-0x`, `ver.patch-on-0x`, `ver.semver-from-1`

### 4. `@experimental`

- **An `@experimental` API may change or be removed in any minor,** before 1.0 and after it. Today that covers groups, request/response, `kernel.request`, tools on contracts, `kernel.inspect()`, `@isoloop/webmcp` and `@isoloop/balancer`.
- **It must be visible.** Each one is marked `@experimental` in its TSDoc and listed on one docs page, and a change to it is called out in the changelog.
- **Leaving `@experimental`** is a decision recorded in that API's ADR. After that it follows decision 3.

Rules: `ver.experimental`, `ver.experimental-marked`, `ver.experimental-exit`

### 5. Patches during a preview cycle

Pre mode applies to the whole repo, so while `main` previews `0.2.0-next.N`, it can't release a `0.1.1`.

- **When a fix for the current release is needed,** cut `release/0.1` from the latest `v0.1.x` tag, backport the fix, and release the next patch from that branch. Its version PR and its release go through the same checks. *(Amended 2026-11-28: `release/0.N` always exists, from the minor's release on. It's cut at `v0.N.0` when that minor ships (`release/0.1` was cut from `v0.1.0` on 2026-11-24) and collects fixes as they merge on `main`: each is cherry-picked, or redone by hand where the pick doesn't apply, in a PR that links the `main` PR. Several fixes can collect on it; a patch ships only when the maintainer stages it from the branch. Cutting `release/0.N+1` admits it by exact name, as below, and the previous branch is deleted when its minor gives up `latest`.)*
- **The fix goes to `main` first (amended 2026-11-23).** The backport is its own PR into the branch, a cherry-pick or a fresh fix for the older code, with its own regression test. CI and the steward run on it like on any PR.
- **Only a small backport is made (amended 2026-11-23).** If the fix doesn't apply as a small, reviewable change, it ships in the next minor, which is brought forward if it's urgent.
- **Such a branch is admitted when it's cut (amended 2026-11-22).** Until then only `main` can stage (decision 6). Cutting one includes adding it to the `npm` environment by its exact name and giving it a ruleset. A pattern such as `release/*` won't do: version-PR branches have names that match it, and no ruleset protects them.
- **The release workflow runs on `main` and the admitted branch (built 2026-11-24).** Its stage and finish jobs and `scripts/release/rules.ts` (`RELEASE_BRANCHES`) accept `main` and `release/0.1` by exact name. *(Amended 2026-12-08, accepted with ADR 0029: `main` and the current `release/0.N` branch, each by exact name.)* A release branch stages `x.y.z` of its own line only, and a finish runs on its stage's branch.
- **The branch lives until the next minor ships (amended 2026-11-23).** One such branch exists at a time. It's deleted when `0.2.0` is `latest`, and its tags stay. It is never merged back into `main`.
- **A patch to an older line isn't made (amended 2026-11-22, restated 2026-11-23).** Once `0.2.0` is `latest`, a `0.1.x` must not take that dist-tag back, so the release workflow refuses it. Decision 9 says why.
- **The branch is created only when needed.** Most cycles won't need one. *(Amended 2026-11-28: no longer so. `release/0.N` always exists from `v0.N.0`, as the first bullet's amendment says.)*

Rules: `ver.patch-branch`, `ver.fix-main-first`, `ver.small-backports`, `ver.release-branch-admitted`, `ver.release-branch-lifetime`, `ver.no-older-line-patch`

### 6. Tags and GitHub Releases

- **Every published version has a tag `v<version>`** on the commit it was built from.
- **The tag follows the publish (amended 2026-11-22).** The `finish` run below makes it, for previews and releases alike. A tag is a record: pushing one starts no release, CI or Pages deploy. Before the amendment the Prerelease workflow tagged previews after publishing, and a release tag pushed by the maintainer was to start the release.
- **GitHub Releases** exist for 0.1.0 and later. Prereleases get none: they're for this project and `isoloop/web`, and their tag and changelogs are enough. `finish` makes the Release. Its text is `.github/releases/<version>.md` where that file exists, as for 0.1.0, whose changelogs would repeat every preview's entries. Otherwise it's generated from the changelog sections (amended 2026-11-22).

**How a version is released (amended 2026-11-22).** One workflow, `.github/workflows/release.yml`, releases previews and releases. It's started by hand, and it's a dry run unless told otherwise. The npm dist-tag comes from the version: `next` for `-next.N`, `latest` for a plain `x.y.z`.

1. **Stage.** A run on `main` (or on a release branch admitted under decision 5), started on the maintainer's word for that version, runs the full CI on its commit.
   - A build job, without `id-token`, packs the tarballs and prints their shasums.
   - A stage job installs no dependencies and runs `npm stage publish` on those tarballs. It runs in the GitHub environment `npm`, which admits only `main` and such branches.
   - The run's summary is the approval checklist: the packages in the order below, with version, shasum and link.
2. **Approve.** The maintainer approves each package on npmjs.com with 2FA.
   - None is approved until all of them are staged, scanned by npm and match the run.
   - The order follows the dependencies: protocol, codec, dom and vite; then bus and runtime; then host, react and preact; then balancer, devtools, webmcp, federation and the `isoloop` CLI.
3. **Finish.** A second run checks every package on npm: the version, the dist-tag, the provenance, and the workflow, ref and commit that provenance attests. Only then does it make the annotated tag on the staged commit and, for a release, the GitHub Release.

When it goes wrong:

- **Only some packages staged:** none is approved. The maintainer rejects those, and only the stage job runs again, on the same tarballs. An "already staged" error is a failure, never skipped, since the job can't see whose tarball is staged.
- **A problem before the first approval:** all are rejected.
- **A problem after it:** the set is finished, and the fix ships in the next version.
- **Workflow files don't change on `main` between a stage and its `finish`:** GitHub can refuse a job's tag on a commit whose workflow files differ.

Pages isn't part of a release. It serves a redirect to isoloop.dev, and `pages.yml` is run by hand when that changes.

**What the gate is.** Each package trusts only `release.yml` in the environment `npm`, allowed to stage and neither to publish directly nor to change dist-tags. Tokens are disallowed. There is no fallback to a token or to a publish from someone's machine: if the gate doesn't work, the release waits. One exception is for a new package's placeholder (*A new package*, below).

- **It stops** a publish without the maintainer's 2FA. That holds against a mistake, any tool or job holding GitHub credentials, and a dependency that runs during the build.
- **It doesn't stop** a bad tarball from being staged, or approved. Anyone who can change `main` or the repository's settings can change what gets staged, and what a run's summary says about it. The approval is only as good as what the maintainer checks before giving it, and `finish` checks after the publish.
- **It doesn't protect** the maintainer's npm account or a session signed in to it. So approvals and trust changes are made in the browser, and the machines where automated tools run stay signed out of npm.
- **It doesn't protect the tags.** The `tags` ruleset stops a tag moving or being deleted, not being created, so npm's provenance, not the tag, proves what was published.

**Trust entries** (amended 2026-12-09). Each package has exactly one trust entry: `release.yml` in `isoloop/isoloop`, environment `npm`, stage only, with direct publishing and dist-tag changes both off.

- **Who changes an entry, and when.** Only the maintainer adds or deletes an entry, and only in the browser: no script, workflow or command line adds or deletes one. When adding an entry, the maintainer notes its id and the time it was added (UTC). An entry is deleted only when it has expired (added more than 2 days ago, with nothing published through it) or is wrong (anything other than the one entry above: a second entry, another workflow, direct publishing or dist-tag changes allowed), and always before its replacement is added. No stage runs until the package's entry is right. When it's unclear whether an entry has expired or is wrong, nothing is deleted and no stage runs until the maintainer decides. A correct entry that a publish has used is removed only by an ADR decision.
- **Expiry.** A new entry expires unless its first successful publish happens within 2 days; npm's docs give no expiry for a validated entry; an expired entry can't be used or edited.
- **One entry, checked.** After any trust change, the maintainer checks in the browser that the package shows exactly the one entry above. If it doesn't, no stage runs, and the entry is handled as a wrong one. Nobody tests on a live package how many entries npm allows.
- **Repository identity.** npm's docs say an entry's first successful publish binds it to the repository's immutable identity, and that the workflow file, the environment and a package's `repository.url` must match exactly. They don't say what a rename, transfer or recreation of the repository does. We take it that any of these, or renaming `release.yml` or the `npm` environment, or changing a package's `repository.url`, can stop the entries matching, while each still looks correct in the browser. Before any of these, the maintainer checks the trust entries. The only sign of a broken entry is a stage refused at sign-in, and then everything stops: nothing is added or deleted until the maintainer decides. If the repository's identity does change, every package's entry counts as wrong: each is deleted and added again, and all of them are approved within one 48-hour window.
- **The 48 hours.** They apply to every new or re-added entry: the stage that first uses it is approved within 48 hours of the time the entry was added, counted from the earliest when there are several. If that can't be met, the entry is left to expire and is replaced as above. There's no direct publish and no token instead.
- **Before each minor,** the maintainer checks in the browser that every package has exactly the one entry above. A mismatch is a wrong entry: no stage runs until it's fixed. `finish` checks provenance on every publish, but no check looks at the entries themselves, so only this one would catch an entry that has drifted.

**Moving to it.** The gate holds only once it's the only way in, because npm accepts a publish that matches any one of a package's trust entries.

1. The stage-only entries are added next to `prerelease.yml`'s.
2. `0.1.0-next.12` rehearses the whole path.
3. The old entries are revoked and `prerelease.yml` is deleted, all before 0.1.0. Until then nobody runs it.

The rehearsal is also where these are found out, since npm's docs don't say or we haven't seen them:

- whether provenance survives an approval (`finish` fails if it doesn't);
- how long the scan takes;
- whether a staged and approved version counts as the publish a new trust entry needs within 2 days (answered 2026-11-27: `0.2.0-next.0`, staged and approved, validated its new entries; the approval still comes within 48 hours, since stage and approval can't be told apart);
- whether a version can be staged again after a reject (if not, a failed stage means the next version);
- whether the approval page shows the shasum to compare.

**A new package** (amended 2026-12-07). npm's trusted publishing can't create a package: `npm trust` needs the package to exist, and OIDC publishing can't make a new name. So a new `@isoloop/*` package starts with one exception to "no publish from someone's machine":

1. **The placeholder.** The maintainer stage-publishes an empty `0.0.0` by hand, from a throwaway login. npm publishes `0.0.0-stage` publicly at stage time, and the maintainer approves `0.0.0`. The placeholder holds a README with only an `@next` install line and a link to the repo, and has no code.
2. **Both versions are deprecated at once,** with "Placeholder. Install @isoloop/<pkg>@next until <first minor>".
3. **Then the trust entry** is added (`release.yml`, environment `npm`, stage publish only), and only once the version PR is merged and the dry run is green. Approval must follow within 48 hours of adding it (*Trust entries*).
4. **Every real version** still comes only from `release.yml`, with provenance, which `finish` enforces.
5. **`latest` stays on the placeholder** until the package's first minor release.

The first case is `@isoloop/federation`, for `0.3.0-next.2`.

Rules: `ver.tag-per-version`, `ver.github-releases`, `ver.release-workflow`, `ver.stage-approve-finish`, `ver.approval-order` (amended), `ver.stage-only-trust` (amended), `ver.pages-by-hand`, `ver.new-package-placeholder` (amended), `ver.one-trust-entry`, `ver.trust-entry-check`, `ver.trust-entry-changes`, `ver.trust-entry-deadline`, `ver.trust-entry-identity`

### 7. Guards in CI

- **No accidental 1.0.** The changeset check fails on any changeset that asks for a `major` bump while the version is below 1.0.0, unless the PR has the `release-1.0` label. The maintainer adds that label when 1.0's previews are to start. On 0.x a breaking change is a minor (decision 3).
- **Version PRs pass on their own.** A PR whose diff only consumes changesets (the changeset files, `.changeset/pre/`, the `version` fields and the `CHANGELOG.md`s) passes the changeset check without the `no-changeset` label. The check reads the diff, not the branch name.
- **The release workflow refuses mixed versions** (#221's rule for previews, extended to releases on 2026-11-22). It stages only if every package shares one version: a `-next.N` in pre mode, or a plain `x.y.z` out of it.

Rules: `ver.no-major-below-1`, `ver.version-pr-passes`, `ver.no-mixed-versions`

### 8. The versions before this ADR

Once `isoloop/web` has moved to `0.1.0-next.0`, every `0.0.0*` version of each `@isoloop/*` package is deprecated on npm: the `0.0.0-next.<sha>` builds, `0.0.0-stage`, and the `0.0.0` placeholder that `latest` points to. The message is "Pre-release builds; install @isoloop/<pkg>@next until 0.1.0". The maintainer runs `npm deprecate`, since it needs their npm login. The versions aren't unpublished: that would break old lockfiles, and npm limits it anyway.

Rules: `ver.old-versions-deprecated`

### 9. What is supported (amended 2026-11-23)

Grilled 2026-11-23, Q1–Q13, yes to all.

- **Only the version on npm `latest` is supported.** When `0.2.0` takes `latest`, every `0.1.x` is unsupported. `next` previews are never supported. We encourage everyone to move to `latest`.
- **No backports to an older line.** Decision 5's branch patches the current `latest` only.
- **A security bug in an unsupported version** is fixed in `latest` and published as a GitHub security advisory that names the affected range and the fixed version.
- **`npm deprecate` is for a known bug.** We deprecate a range with a known security or data-loss bug, with the message "Upgrade to latest". We don't deprecate every superseded minor by default.
- **Breaking changes are listed.** Each minor's changeset names its breaking changes and the migration. It's a convention the steward checks, with no extra tooling.
- **Where it's said.** One sentence, "Only the latest release is supported": here, in `SECURITY.md`, in the README and in the docs.
- **0.x only.** At 1.0 the policy is decided again, since a previous-minor window may be expected then.
- **Apps and the site (web repo) are outside it.** They deploy from `main` on a fresh tag, with no branches and no backports.

Rules: `ver.latest-only`, `ver.security-advisory`, `ver.deprecate-known-bug`, `ver.breaking-listed`

### 10. A breaking change ships with a codemod (amended 2026-11-24)

Decided for the 0.1.1 plan (decision 12, [#427](https://github.com/isoloop/isoloop/issues/427)), from the web repo's move to 0.1.0, where each API change meant migrating the apps by hand.

- **The rule.** A breaking change to a stable API in a minor (on 0.x, decision 3), and from 1.0 in a major, ships with a codemod that migrates it, in the same release. Without one it doesn't ship. The changelog entry links the codemod.
- **Stable API** is what the API check compares: every export in the published `.d.ts`, the isolate seam included (`IsolateContext`, `defineIsolate`, the DOM subset, the adapter hooks), except `@internal` exports, which it leaves out. The host↔worker protocol isn't covered, because both ends ship in one build (decision 1). *(Amended 2026-12-27: a type tagged `@internal` still counts where the type of a public export of its package leads to it, without its `@internal` members. That is how the DOM subset is compared ([ADR 0021](0021-source-layout-and-entry-points.md), decision 8). A type of `@isoloop/protocol` that only travels between the host, the workers and the bus is compared too, but a change to it needs no codemod, because both ends ship in one build (decision 1). One that an app can reach through a public export of another package is stable like any other export, as `Retention` is through `@isoloop/bus`. When unsure, treat it as stable.)*
- **`@experimental` APIs** (decision 4) get a codemod when the change is mechanical, and a migration note otherwise.
- **Running it.** `npx isoloop migrate` reads the installed `@isoloop/*` version and applies each step up to the latest; `npx isoloop migrate 0.2` names the target. A dry run is the default and prints the diff; `--write` applies it. The command lives in the CLI package (`packages/cli`, published as `isoloop`).
- **What a codemod covers.** Renames, moved imports, changed argument shapes and removed options with a replacement get a full codemod, with before/after fixtures. A behaviour change with no syntax to rewrite gets a `// isoloop-migrate:` comment where the code uses it, and a migration section in the guide.
- **The CI gate.** A changeset whose summary starts with `breaking:` fails the changeset check unless the PR adds a codemod with fixtures under `packages/cli/src/migrate/<version>/`. The steward reports a breaking change that has no codemod. *(Amended 2026-12-23: a removal that ends a deprecation needs no new codemod when a step from an earlier release already rewrites the removed shape and is still in the CLI. It goes in a PR of its own, with no other breaking change. Its changeset still starts with `breaking:` and gives the `isoloop migrate <version>` command that runs that step, such as `npx isoloop@latest migrate 0.2 --from 0.1 --write`. The gate lets that PR through only when it is labelled `codemod-shipped`, which the maintainer adds after checking that the step covers the removal. A commit pushed after the label goes back to the maintainer.)*
- **The parser.** Codemods parse TypeScript and JSX with `oxc-parser`, from the same project as the repo's oxlint and oxfmt, and rewrite by text edits at its source positions, so a user's formatting is kept and no printer is needed. It sits behind our own `parse` and `edit` interface, with conformance tests, so it can be swapped. TypeScript 7's own API is the expected replacement once it's stable; 7.0.2 exposes it only as `typescript/unstable/*`. *(2026-12-27: TypeScript 7.1 ships it as `typescript/sync` and `typescript/ast`, and the docs scripts use it. Codemods still parse with `oxc-parser`.)*
- **Proved on real apps.** The web repo's plant-bench runs the codemods on every run branch that needs them. A codemod that fails there blocks the release.
- **When.** The command, the gate and the parser interface are built in 0.2, before the first breaking change lands on `main`. Nothing changes in 0.1.x, which has no breaking changes (decision 3).

Rules: `ver.codemod-rule`, `ver.codemod-gate`, `ver.migrate-command`, `ver.migrate-comments`, `ver.codemod-parser`, `ver.experimental-codemods`, `ver.codemods-on-real-apps`

## Consequences

- **Every published version sorts in the order it was made.** `^0.1.0-next.0` ranges and npm's `next` behave as people expect.
- **One version number answers "which build is this":** across packages, through the tag, and in each package's `CHANGELOG.md`.
- **Every version costs the maintainer one approval per package and a wait for npm's scan,** previews included (amended 2026-11-22). Previews will be fewer or slower, and a release can't go out while the maintainer is away.
- **A release can be partly public for a while** (amended 2026-11-22). Each approval moves that package's dist-tag at once. The order means a published package never depends on one that isn't published yet.
- **A version can be on npm without its tag** until `finish` runs (amended 2026-11-22).
- **The isolate seam check stays sound on 0.x** at the cost of one rule: a seam addition waits for a minor.
- **`@experimental` stays a real promise** without freezing the balancer or WebMCP at 1.0. Users of those APIs must read the changelog at each minor.
- **A `release/0.x` branch, when there is one, is a second place to apply fixes.** Backports are by hand, and only small ones are made (decision 5). *(Amended 2026-11-28: there always is one, the current minor's.)*
- **Users of an old version get no patch** (amended 2026-11-23). They upgrade to `latest`, and on 0.x that may mean taking a breaking minor.
- **An urgent fix can wait for an unfinished minor** (amended 2026-11-23), when the fix is too large to backport.
- **More steps for the maintainer** around the first 0.1.0: `pre exit`, the version PR, the stage, the approvals and `finish`, then `pre enter next` for the next cycle (amended 2026-11-22).
- **Anyone who installs `@isoloop/<pkg>` without `@next` before 0.1.0** gets the placeholder, now with a deprecation message saying what to install instead.

## Alternatives considered

- **A standing `release/0.x` branch for every minor** (amendment of 2026-11-23). Rejected: it costs a ruleset, CI, a Changesets state and hand cherry-picks every week, for a line we've told people to leave. *(Taken 2026-11-28, for the current minor only: fixes collect on its branch without a release each time, and `isoloop/web` uses the same branch for the live site. The cherry-picks are the cost; there's still one branch at a time.)*
- **Support the previous minor for a window** (amendment of 2026-11-23). Rejected for 0.x, where a minor may break anything; revisited at 1.0.
- **Keep `0.0.0-next.<sha>`,** perhaps with a timestamp. It needs no version PR, but it never leads to a release, and only a timestamp would fix the order, which Changesets doesn't produce.
- **Publish every merge to `main` as a snapshot** (`0.1.0-next-<date>`). Fewer steps, but changelogs would have no sections, and the web repo would chase builds nobody chose.
- **Treat every 0.x minor as a major for the seam,** so patches may add to it. Rejected in ADR 0012: a 0.4 host would refuse 0.3 isolates that would run fine.
- **Patches only fix, even outside the seam.** Simpler to state, but host-side additions would wait a whole cycle for no reason the check needs.
- **No previews after 0.1.0:** every release goes straight to `latest`. Simpler, but the web repo couldn't try a minor before users get it.
- **`@experimental` must graduate or go by 1.0.** It would tie 1.0 to a browser shipping WebMCP and to the balancer's design settling.
- **Block majors outright,** with 1.0 done by hand outside the checks. A label is the same safety with the same steps as any other release.
- **A separate tag prefix for prereleases** (`next-v0.1.0.N`). The semver suffix already says what a tag is.
- **Unpublishing the `0.0.0*` versions.** See decision 8.
- **Direct publishing behind a GitHub environment, with the build split off** (amendment of 2026-11-22). No approvals to give. Rejected: whoever holds the maintainer's GitHub credentials, as agents do, can change the environment and publish.
- **Stage-only for releases, direct publishing for previews** (amendment of 2026-11-22). Previews would stay quick. Rejected: any one trust entry authorises a publish, so the direct one would be the way around the gate.
- **Two stage-only workflows** (amendment of 2026-11-22). Rejected: two paths to audit, and previews wouldn't rehearse the path a release takes.
- **The tag first, starting the release** (decision 6 until 2026-11-22). Rejected: the tags ruleset forbids moving or deleting a tag, so a rejected stage would leave the version's tag on the wrong commit for good.
- **Approving with the npm CLI** (amendment of 2026-11-22). Faster for 13 packages. Rejected: agents share that shell's npm session, and npm can skip 2FA for 5 minutes after a prompt.
- **Skipping packages that are already staged** on a re-run (amendment of 2026-11-22). Rejected: the job can't list staged versions, so it can't tell whether one is its own tarball.
- **Deploying Pages with each release** (decided 2026-11-07, dropped 2026-11-22). The redirect doesn't change with a release, and the `github-pages` environment refuses deploys from tags.
- **Generated notes for 0.1.0's GitHub Release** (amendment of 2026-11-22). Rejected: they'd repeat the preview cycle's changesets as the first release anyone reads.

Rules: `ver.no-standing-branches`, `ver.no-support-window`, `ver.no-direct-publish`, `ver.no-tag-first`, `ver.no-cli-approval`

