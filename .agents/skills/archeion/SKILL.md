---
name: archeion
description: Turn a repo's decision records (ADRs) into a registry of facts with history, keep it in step as ADRs change, and build interactive views of it. Use for /archeion init, update, run or build, or when the user asks to extract, update or view the rules behind their ADRs.
metadata:
  archeion-version: "0.4.0-next.0"
  archeion-fingerprint: "sha256-30b836846a60bea08434cc0bfe1e1636e3f3d23bca3e98f3a3cf34c6d777ab14"
---

# Archeion

Archeion keeps a **registry of rules**: one fact per rule, each with a history of typed events, extracted from the repo's ADRs. You do the reading and judging. The `archeion` command does everything exact. Never hand-write what it generates: the rules `README.md`, the site, `shipped` events and `since`.

## Running the CLI

This skill's version is `archeion-version` in its frontmatter's `metadata`; below, `<version>` means that value.

- When the repo has `node_modules/@sabbz/archeion`, run its install: `npx archeion <command>`, or the package manager's `exec`. Without it, bare `npx archeion` fetches a different package.
- Otherwise run `npx @sabbz/archeion@<version> <command>`, never another version. It adds nothing to the repo.

**First step of `init` and `update`:** run `archeion --version`. When it isn't `<version>`, or `check` says this skill is from another version, stop. Tell the user to run `archeion skill` with the installed CLI and start the command again, and wait. Never write `.agents/skills/` or `.claude/skills/` yourself. An install older than the skill usually means a stale `node_modules`: the package manager's install fixes it.

The CLI needs Node 22.12 or later. Check with `node --version` first. Without it, stop and tell the user: never do the CLI's work by hand, since the result would differ from CI's.

Below, `archeion <command>` means whichever of the two applies. The format and the steps are on this page, and `check`'s messages say what to fix. Archeion's own decision records live in Archeion's repo, not this one: don't search the disk for them.

## The CLI

| Command | Use |
| --- | --- |
| `archeion build [--out <dir>] [--base <path>] [--specimen]` | Writes `rules/README.md` and the site (`web/index.html`, `web/rules.json`). Run it after every registry change. |
| `archeion check [--base <rev>] [--no-rules] [--rules-moved] [--record] [--json]` | Validates the registry, and pairs ADR changes with rule changes since the commit in `state.json`. Run it before you show or commit anything; exit code 0 means it passed. `--record` writes `HEAD` and its date to `state.json` after a pass. Each problem ends with its id, such as `[ref.ambiguous]`; `--json` gives `{ version, problems: [{ id, file, message, rule? }], notices }`. |
| `archeion triage [--base <rev>] [--json]` | What each ADR decides and what changed since the commit in `state.json`, read without a model: every unit with the ids on its `Rules:` line and the rules citing it, their mismatches, each of its blocks with whether it's likely a fact, the items under alternatives sections, the blocks it couldn't read, and each change since the base with its kind (`cosmetic`, `reworded`, `changed`, `added`, `removed`, `status`). It reads the working tree, so uncommitted edits show. Start `init` and `update` from `--json`. |
| `archeion serve [--port <n>]` | The site on localhost, port 2724 or the next free one, rebuilt on change. |
| `archeion ship <version> [--date YYYY-MM-DD] [--dry]` | Marks the rules targeting `<version>` as shipped. Try `--dry` first. |
| `archeion migrate [--dry-run] [--json]` | Moves the registry to this CLI's format and lists what's left as `check` problems. It needs a clean tree; `--dry-run` writes nothing. See "Moving to a new format". |
| `archeion skill [--dir <path>] [--force]` | Installs or updates this skill in `.agents/skills/archeion/`, and in `.claude/skills/archeion/` when the repo uses Claude Code. It refuses to replace a copy someone edited, unless `--force`. |

Every command except `skill` takes `--root <dir>`, and every command rejects flags it doesn't know (exit code 2). Without `--root`, it finds the folder from `archeion.json`: `.archeion/` first, then the one in the repo.

**After a squash merge** the commit `check --record` stored is gone from `main`; `check` then pairs from its recorded date and says so. That is expected. A `state.json` with no date fails once its commit is gone: fetch the full history or pass `--base`.

## Commands

- **`/archeion init`**: once per repo. Stop and suggest `update` if `archeion.json` already exists, unless the user passed `--force`.
- **`/archeion update`**: bring the registry up to date with ADR changes since the commit in `state.json`. When `check` or `triage` notes `format <n>: run archeion migrate`, move the registry first (see "Moving to a new format").
- **`/archeion run`**: run `archeion serve` in the background and give the user the URL it prints.
- **`/archeion build`**: run `archeion build` with the user's `--out` / `--base`, and report where the site is.

## init, step by step

1. **Find the ADRs.** Look for `docs/adr`, `doc/adr`, `adr`, `docs/decisions`; ask if none or several. Ask where the Archeion folder goes (default `.archeion/`), and create it with:
   - `archeion.json`: `{ "formatVersion": 1, "project": "<Project>", "adrDir": "<adr folder>", "github": { "owner": "<owner>", "repo": "<repo>" } }`, plus `"sources": { "rfc": "docs/rfcs", "plan": "docs/plans" }` for any folders of RFCs, plans or other decision documents the rules should cite. Take the owner and repo from `git remote get-url origin`; when there's no remote, ask the user. Leave `rulesLinesFrom` out for now (step 8 adds it). Leave `theme` out too, for the default look (`archeion`), unless the user asks for `"neutral"`, or for `"custom"` with a `theme.json` beside it;
   - `rules/concepts.json`, one `rules/<concept id>.json` per concept, and `rules/keywords.json` as `[]`;
   Never edit the repo's root `.gitignore`: `archeion build` writes `<folder>/.gitignore` (holding `web/`) when it's missing.
2. **Run `archeion triage --json`.** It lists every ADR's units: each is a decision or amendment you account for. Read a few ADRs with units and a few in `withoutUnits`. When decisions sit in sections the reader has no name for (a proposal, design or implementation section), propose those names for the `adr` key in `archeion.json` (`"adr": { "decision": ["Proposal"] }`, also `alternatives` and `notUnits`; ADRs not in English may need `hints` signal words), and once the user accepts, run `triage` again. Each ADR's `alternatives` are the candidates for rejected rules.
3. **Read every ADR in full,** amendments included, and the code where a fact names a default, a limit, an error code or an event name. A fact must be true **today**: when an ADR and the code disagree, the rule follows the code and you list the mismatch for the user (don't fix their ADR). When there's no code to compare with, say so: report those facts as **not verifiable**, never as "no mismatch".
4. **Propose concepts:** the areas the rules group into, each with a short prefix. Fit the number to the repo: a few for a handful of ADRs, up to about 20 for a large registry. Show them and let the user adjust before extracting.
5. **Extract the rules** (see **Writing rules** and **The format**), concept by concept. Then a closing pass: walk every unit `triage` listed paragraph by paragraph and item by item, sub-headings and lists included, and account for each fact as a rule or an open point. Each unit's `blocks` are a hint, not a verdict: a block with `fact: false` names the `rule` that set it aside (an example, a lead-in, a reason) and usually needs no rule of its own; a likely fact no rule states is worth a second look. Read both and decide yourself. Facts in sections outside the units (design, parameters, implementation details) are rules too.
6. **Run `archeion build`, then `archeion check`,** and fix every failure.
7. **Show the counts** (total and per concept), the mismatches and not-verifiable facts you found, and anything you couldn't settle.
8. **Ask before adding `Rules:` lines** to the user's ADRs (it edits their files). If yes: add the lines (see **`Rules:` lines**), set `"rulesLinesFrom"` in `archeion.json` to the first ADR number that has them, and run `archeion build` and `archeion check` again until they pass. `triage` lists the units still without a line and every mismatch between a line and the events citing its heading.
   - **Offer the CI workflow** (template below).
   - **When the repo has a `package.json`, ask once:** install `@sabbz/archeion` as a devDependency pinned to `<version>` (faster, offline, locked in the lockfile), or keep using `npx`. Both are fine; don't push either. A repo without a `package.json` isn't asked.
   - **Commit the skill folders** `archeion skill` wrote (`.agents/skills/archeion/`, and `.claude/skills/archeion/` if it wrote one), so the team shares one version. To upgrade later: bump the version, run `archeion skill`, commit.
9. **Ask: one PR for everything, or one PR per concept?** When `Rules:` lines name rules from more than one concept, recommend one PR: a per-concept PR fails `check` until the others are in.
10. **Commit the work on the PR branch, then run `archeion check --record`** to write that commit and its date to `state.json`; commit `state.json` too. Open the PRs. Each PR body lists every rule (id, status, statement) and the open points: every unit `triage` listed either has rules or events, or is an open point with the reason it has none. With no remote, the PR body goes in your reply and the commit message. Never commit a PR body or scratch notes: a run adds only what these steps name.

### The CI workflow

Offer this as `.github/workflows/rules.yml`, with the action versions the repo already uses. It re-runs when a label changes, so the two exemptions work as labels:

```yaml
name: Rules
on:
  pull_request:
    types: [opened, synchronize, reopened, labeled, unlabeled]
  push:
    branches: [main]
permissions:
  contents: read
jobs:
  check:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
        with:
          fetch-depth: 0 # pairing needs the history back to the base
      - uses: actions/setup-node@v7
        with:
          node-version: 22
      - name: archeion check
        env:
          LABELS: ${{ join(github.event.pull_request.labels.*.name, ',') }}
          BASE: ${{ github.base_ref }}
        run: |
          flags=""
          case ",$LABELS," in *,no-rules,*) flags="$flags --no-rules" ;; esac
          case ",$LABELS," in *,rules-moved,*) flags="$flags --rules-moved" ;; esac
          if [ -n "$BASE" ]; then flags="$flags --base origin/$BASE"; fi
          npx --yes @sabbz/archeion@<version> check $flags
```

`no-rules` is for an ADR edit that changes no fact but isn't cosmetic, such as rewording a decision without changing it (spacing, punctuation, case, link targets, `Rules:` lines and acceptance lines already pass on their own); `rules-moved` for rules moving to another registry. The label names are the repo's choice. Write the version out in place of `<version>`; a repo with the devDependency runs its install and `npx archeion check` instead.

## update

1. **Run `archeion triage --json`.** It compares each ADR with its version at the commit in `state.json` (or its recorded date when a squash merge removed it, and it says so) and lists each changed unit with its kind:
   - `added`: a new decision or amendment, usually new rules or new events;
   - `changed` (a value differs): usually an `amended` event, with `prev`;
   - `reworded` (same values): usually a `clarified` event, with `prev`, or nothing when the meaning is the same;
   - `cosmetic`: nothing;
   - `removed`, or a `status` change outside the units: the rules it decided are superseded, withdrawn or rejected;
   - changes outside the units (Context, Consequences): read them, but they rarely change a rule.

   The kinds guide you; only `cosmetic` and `status` are exact. Read each changed unit in full before you decide.

   **When `state.json` is missing or has no commit,** find the base before changing anything: the last commit that changed the rules, `git log -1 --format=%H -- <folder>/rules`. Pass it as `--base` to `triage` and to `check --record`, and say so in the PR body.
2. **For each changed unit, audit the registry.** Often the PR that changed the ADR already changed its rules, since `check` pairs them unit by unit. For each fact the change adds or changes:
   - no rule yet: add a **new rule**;
   - the rule's events don't cover the change: add the event (`amended`, `clarified`, `superseded`, `withdrawn`, `removed`, `corrected`, `reopened`);
   - the change is in force (merged code, or for a repo rule the merged PR that put it in force) and the rule has no `built` event for it: add the `built` event, with that PR as its ref, from `git log` and the PR history;
   - otherwise nothing.

   A fact must be true **today**: check the changed claim against the code, not only the ADR's wording. When they disagree, the rule follows the code and the mismatch goes in the PR body. Never delete a rule or change an id. **Events are append-only:** never retype, redate or delete a past event; add a new one for what changed, or `check` fails. Only an event recorded wrong (the wrong type or date for what happened then) is put right, with a `corrected` event whose `"corrects"` names it, such as `"corrects": "decided 2026-11-27"`. A deleted ADR or a changed decision is never a correction.

   **When an ADR file is deleted,** leave the past events citing it as they are: `check` reads the deleted file from git history. Append `withdrawn` (or `superseded`) to each rule it decided, citing the PR that deleted it. **A closing event sets a closed status:** after `removed` or `withdrawn` the status is `withdrawn`, after `superseded` it is `superseded` (a `rejected` rule stays `rejected`); only a `reopened` event makes an open status right again. If the ADR was renamed or renumbered instead, repoint its refs to the new file. Never copy ADRs into the Archeion folder.

   Every changed unit `triage` listed either gets rules or events, or is an open point in the PR body with the reason it has none.
3. **Run `archeion build`, commit the rule changes on the PR branch, then run `archeion check --record`.** It pairs the committed changes and moves `state.json` to that commit once everything passes; commit `state.json` and open one PR (with no remote, as in init step 10). When the audit found nothing to change, the PR holds only `state.json`, and its body says the registry was already in step.

## Moving to a new format

A new Archeion may read the registry in a new format. `check` and `triage` then note `format <n>: run archeion migrate`. Do this before an `update`:

1. **On a clean tree, run `archeion migrate --json`.** It rewrites only the registry files, and `applied` lists every change it made. Read the `close-rule` entries: each rule was closed because its last event says so. If one holds again, tell the user; it needs a `reopened` event, citing the PR that brought it back.
2. **Commit what it wrote** with `@sabbz/archeion` bumped in `package.json` and in the CI workflow's `npx` pin, in the same commit. Then ask the user to run `archeion skill`, as in "Running the CLI".
3. **Fix each `todo` item, by its id.** Each is a `check` problem. You propose each fix; the user confirms any ADR edit before you make it.
   - `rule.closed-status`: a rule's last event closed it, but its status is open. For `superseded`, find the rule that replaced it in the ADR, then set `supersededBy` and the status. If the rule holds again, add a `reopened` event instead.
   - `unit.rules-line-missing`: the reader counts this ADR unit, and it has no `Rules:` line. Propose the line: the rules the unit decides, or a `(bears on)` line when it decides none.
   - `unit.mismatch`: a unit's `Rules:` line and the events citing its heading disagree. Add the id to the line, move it to a `(bears on)` line, or repoint the event's ref, whichever matches what the unit decides.
   - `unit.unknown-rule`: a `Rules:` line names a rule that doesn't exist. Fix the id, or add the rule.
   - `ref.ambiguous`: two ADR files share the number and both have the heading. Read both, and repoint the ref to `adr/<file name>#anchor` for the one the event came from. `git log -p` on the rules file shows when it was added.
   - `ref.adr-missing`, `ref.adr-renamed`: repoint the ref to the heading that holds the decision now.
   - `ref.adr-deleted`: append `withdrawn` or `superseded` to the rule, citing the PR that deleted the ADR.
   - `event.repeated-close`: the same closing event twice. If the second one is wrong, drop it, with a `corrected` event when it was already merged; if the rule was reopened between them, add the `reopened` event.
   - `rule.status-fields`: the message names the field to set or remove.
   - Any other id: the message names the fix.

   `otherProblems` counts pairing and environment problems, such as `event.rewritten` and `pairing.unpaired`. They aren't part of migrating: fix them as `update` does.
4. **Run `archeion build`, then `archeion migrate --json` again.** It says the format is current, and the to-do is done when `todo` is empty. Commit, run `archeion check --record`, and open one PR, as in update step 3.

## Writing rules

- **One fact per rule:** one default, one limit or one behaviour. If an ADR section holds three facts, write three rules and link them with `related`. The test: a statement that joins two behaviours with "and", lists values with different effects, says "X does A; Y does B", or says both what something checks and what it makes, is more than one rule. Archeion's own registry has one that fails it, shortened here: "`archeion serve` serves the page on localhost only, on port 2724 or the next free port above it, and rebuilds it when the rules change". That is three rules: where it listens, which port, and when it rebuilds. Before `build`, re-read every new statement and split the ones that fail.
- **The statement** is one or two present-tense sentences saying what holds, with no why. The why goes in the events.
- **Ids** are `<prefix>.<kebab-slug>`, never changed. A renamed or moved rule gets a new id and keeps the old one in `aliases`.
- **Rejected rules** only for an alternative that answers a real "why don't you just…?". Say that question in the `why`. Smaller options stay in the ADR.
- **`built` events** come from `git log` and the PR history, never from memory. Without history, leave them out and list the rule as an open point.
- **Shipped versions are generated:** give a released rule `target: <version>` and run `archeion ship <version>`. It cites the release's tag as the repo names it (`v1.2.0` or `1.2.0`) and dates the event from it; with no tag, pass `--date`. Never type a `shipped` event or `since` by hand.
- **Keywords** come only from the vocabulary in `rules/keywords.json`, at most four per rule, narrow ideas first. A keyword that only repeats the rule's concept is noise. `init` leaves the vocabulary empty; tagging is a later pass the user asks for.

## The format

What you need to write rules that pass `check`. The [format spec](https://github.com/sabbz-dev/archeion/blob/main/docs/spec.md) is the full reference, with every field, every check id and the order closing events may come in.

- **Files.** `rules/concepts.json` is an array of `{ "id", "prefix", "name", "description", "order" }`. Each concept's rules are an array in `rules/<concept id>.json`, named by the concept's id, not its prefix, and every id in it starts with that concept's prefix. `rules/keywords.json` is an array of `{ "id", "label", "definition", "aliases" }`.
- **Statuses and fields.**
  - `active`: released; has `since` and a `shipped` event (both generated by `ship`).
  - `decided`: has a `target`, the version it's planned for. "Merged but not released" is a `built` event on a `decided` rule, not a status. In a repo that doesn't release versions (a continuously deployed app), product rules target the next minor after the latest tag (`0.1.0` with none), and the PR body says it's a placeholder.
  - `proposed`: may have a `target`, or leave it out until it's decided. A rule built while its ADR still says Proposed stays `proposed`, with a `built` event.
  - `withdrawn`, `rejected`, `superseded`: each needs its event (`removed` serves for `withdrawn`); `superseded` also needs `supersededBy`. None has a `target`.
  - **Repo rules** (`repo: true`: CI, release process, layout) never have `since`, `target` or a `shipped` event. A repo rule is `active` once it has a `built` event, and `decided` before.
- **Events** are oldest first. Each has a `type`, a `date`, a `ref` and a one-line `why`; `amended` and `clarified` also need `prev`, the old wording, so the rule as it was can be read without the ADR. A `corrected` event may carry `corrects`, the type and date of the past event it replaces.
- **Refs** must be something a reader can open:
  - `adr/NNNN#heading-anchor`, anchor required; when two ADR files share a number, name the file without `.md` instead (`adr/0095-mesh-backend#heading-anchor`), the file whose headings hold that anchor, since a bare number they share fails `check`;
  - `<kind>/<name>#heading-anchor` for a document in a folder named in `sources` (the name is the file's leading number, or its file name without `.md`: `rfc/0001#kernel-config`, `plan/m4-devtools-release#scope`);
  - `#123`, `other-repo#123` or `owner/repo#123` for PRs and issues;
  - `vX.Y.Z`, or `X.Y.Z` where the repo's tags have no `v`, for tags.

  **Which heading:** the unit `triage` lists that holds the fact, even when a deeper heading inside it has the words (pairing matches the unit's anchor); never a status heading. A fact decided in one ADR and restated in a later one cites the first for `decided`, and the later one only for its own event. When a document has no heading for the decision, use the nearest anchor and note it as an open point. A fact decided in an RFC or a plan cites it directly; when an ADR later adopts it, the ADR gets its own event.
- **Which ref each event type takes:**

  | Event | Ref |
  | --- | --- |
  | `proposed` | an ADR, a source document, or a PR or issue |
  | `decided`, `clarified`, `amended`, `rejected`, `superseded` | an ADR or a source document |
  | `withdrawn`, `removed`, `corrected` | an ADR, a source document, or a PR or issue (the PR that deleted the ADR, removed the feature or puts the record right) |
  | `built`, `reopened` | a PR or issue |
  | `shipped` | a tag (generated by `ship`) |

  `corrected`: the record put right where it said something the decision didn't. `removed`: taken out, it no longer holds. `withdrawn`: no longer holds, before or after it shipped. `rejected`: considered and turned down. `reopened`: open again after it was settled.

## `Rules:` lines

- In an ADR numbered at or above `rulesLinesFrom`, **every decision and every amendment** ends with `Rules: \`id\`, \`id\``, naming the rules it adds or changes. `check` fails on one without a line.
- **The units** are what `archeion triage` lists. Under the decision section (`## Decision`, `Decisions`, `Decision Outcome`, `Design` or `Detailed Design`, plus names under `adr.decision`): each numbered `###` heading when there are any; otherwise each numbered item with a bold lead (`1. **…**`) directly under the section; otherwise each other `###` heading, holding the items inside it. Text before the first `###` is a unit of its own, and a section with no structure is one unit. Headings for consequences, confirmation, pros, cons or alternatives are not units. Every heading whose text says "amended" or "clarified" is a unit of its own, up to the next heading of the same or a higher level. So is a heading that opens with Update, Refinement, Revision, Amendment, Addendum, Follow-up, Note or Clarification and holds a date; its sub-headings one level down are units too, and so is its text before them. A dated note (`Note (DATE): …`, `Update DATE: …`) that no unit holds is a unit of its own, with no anchor; its `Rules:` line goes right after it.
- An amendment written as an inline note rather than a heading belongs to the decision it sits in: that decision's line names its rules too.
- **The line and the events agree,** both ways, for every heading unit: each rule on the line has an event citing the heading, and each rule with an event citing the heading is on the line. `check` fails on a mismatch; `triage` lists them.
- When a unit names a rule it doesn't decide (a milestone note, a pointer elsewhere, a rule another ADR decided), put it on a line of its own marked ``Rules: (bears on) `id` ``; such a line needs no event citing the heading. A unit can have both kinds of line. When a unit adds or changes no fact of its own, name the rule it bears on most directly this way, and list it as an open point.
- When two rules come from the same spot, list both ids on one line. A `Rules:` line inside a code fence doesn't count. Source documents take no `Rules:` lines.

## Working in parallel

When the registry is large, split extraction across subagents **one concept each**, on your own model, grouping concepts that share ADRs into the same agent so two agents don't edit the same decision. Every PR regenerates `rules/README.md`: when merging several, merge the base in and re-run `archeion build`, never hand-merge it.

## Before you finish

- `archeion check` passes, and every unit `triage` listed has rules, events, or an open point with its reason in a PR body.
- You report the PR links, the counts, the ADR-vs-code mismatches, and the facts you couldn't verify.
