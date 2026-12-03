---
name: archeion
description: Turn a repo's decision records (ADRs) into a registry of facts with history, keep it in step as ADRs change, and build interactive views of it. Use for /archeion init, update, run or build, or when the user asks to extract, update or view the rules behind their ADRs.
metadata:
  archeion-version: "0.2.0"
  archeion-fingerprint: "sha256-6e1def8e02b034b9d243267aaa74d46eaa5e913cb6f4566ab808b0c2d2c5a038"
---

# Archeion

Archeion keeps a **registry of rules**: one fact per rule, each with a history of typed events, extracted from the repo's ADRs. You do the reading and judging. The `archeion` command does everything exact. Never hand-write what it generates: the rules `README.md`, the site, `shipped` events and `since`.

## Running the CLI

This skill is from Archeion 0.2.0, and runs the CLI of the same version:

- When the repo has it installed, read the `version` in `node_modules/@sabbz/archeion/package.json`. If it is 0.2.0, run `node_modules/.bin/archeion <command>` (or the package manager's `exec`). If it is another version, tell the user (the install and the skill disagree; a stale `node_modules` is the usual cause, fixed by the package manager's install) and use `npx` meanwhile.
- Otherwise run `npx @sabbz/archeion@0.2.0 <command>`, always with that exact version, never the latest. It adds nothing to the repo.

The CLI needs Node 22.12 or later. Check with `node --version` first. Without it, stop and tell the user: never do the CLI's work by hand, since the result would differ from CI's.

Below, `archeion <command>` means whichever of the two applies.

The layout, the commands and the format are fixed by Archeion's ADRs: [0002](https://github.com/sabbz-dev/archeion/blob/v0.2.0/docs/adr/0002-commands-and-layout.md) (commands and layout), [0003](https://github.com/sabbz-dev/archeion/blob/v0.2.0/docs/adr/0003-the-registry-format.md) (the format) and [0007](https://github.com/sabbz-dev/archeion/blob/v0.2.0/docs/adr/0007-pairing-adr-changes-with-rule-changes.md) (pairing). The parts you need while working are in **The format** below; read the ADRs when a case isn't covered there.

## The CLI

| Command | Use |
| --- | --- |
| `archeion build [--out <dir>] [--base <path>] [--specimen]` | Writes `rules/README.md` and the site (`web/index.html`, `web/rules.json`). Run it after every registry change. |
| `archeion check [--base <rev>] [--no-rules] [--rules-moved] [--record]` | Validates the registry, and pairs ADR changes with rule changes since the commit in `state.json`. Run it before you show or commit anything; exit code 0 means it passed. `--record` writes `HEAD` and its date to `state.json` after a pass. |
| `archeion triage [--base <rev>] [--json]` | What each ADR decides and what changed since the commit in `state.json`, read without a model: every unit with the ids on its `Rules:` line and the rules citing it, their mismatches, the items under alternatives sections, the blocks it couldn't read, and each change since the base with its kind (`cosmetic`, `reworded`, `changed`, `added`, `removed`, `status`). It reads the working tree, so uncommitted edits show. Start `init` and `update` from `--json`. |
| `archeion serve [--port <n>]` | The site on localhost, port 2724 or the next free one, rebuilt on change. |
| `archeion ship <version> [--date YYYY-MM-DD] [--dry]` | Marks the rules targeting `<version>` as shipped. Try `--dry` first. |
| `archeion skill [--dir <path>] [--force]` | Installs or updates this skill in `.agents/skills/archeion/`, and in `.claude/skills/archeion/` when the repo uses Claude Code. It refuses to replace a copy someone edited, unless `--force`. |

Every command except `skill` takes `--root <dir>`, and every command rejects flags it doesn't know (exit code 2). Without `--root`, it finds the folder from `archeion.json`: `.archeion/` first, then the one in the repo.

**The recorded commit after a squash merge.** `check --record` stores a commit from the PR branch. In a repo that squash-merges, that commit is gone from `main` after the merge, and `check` then pairs from the commit's recorded date instead and says so. That is expected. A `state.json` written before Archeion 0.1.0-next.1 has only `commit`, no date: while that commit exists nothing changes; once it's gone, `check` fails and says to fetch the full history or pass `--base`.

## Commands

- **`/archeion init`**: once per repo. Stop and suggest `update` if `archeion.json` already exists, unless the user passed `--force`.
- **`/archeion update`**: bring the registry up to date with ADR changes since the commit in `state.json`.
- **`/archeion run`**: run `archeion serve` in the background and give the user the URL it prints.
- **`/archeion build`**: run `archeion build` with the user's `--out` / `--base`, and report where the site is.

## init, step by step

1. **Find the ADRs.** Look for `docs/adr`, `doc/adr`, `adr`, `docs/decisions`; ask if none or several. Ask where the Archeion folder goes (default `.archeion/`), and create it with:
   - `archeion.json`: `{ "project": "<Project>", "adrDir": "<adr folder>", "github": { "owner": "<owner>", "repo": "<repo>" } }`, plus `"sources": { "rfc": "docs/rfcs", "plan": "docs/plans" }` for any folders of RFCs, plans or other decision documents the rules should cite. Take the owner and repo from `git remote get-url origin`; when there's no remote, ask the user. Leave `rulesLinesFrom` out for now (step 8 adds it). Leave `theme` out too, for the default look (`archeion`), unless the user asks for `"neutral"`, or for `"custom"` with a `theme.json` beside it;
   - `rules/concepts.json`, one `rules/<concept id>.json` per concept, and `rules/keywords.json` as `[]`;
   - a `.gitignore` line for `<folder>/web/`.
2. **Run `archeion triage --json`.** It lists every ADR's units: each is a decision or amendment you account for. When `withoutUnits` names many ADRs, their template puts decisions where the reader has no name for them: read a few, propose names for the `adr` key in `archeion.json` (`"adr": { "decision": ["Proposal"] }`, also `alternatives` and `notUnits`), and once the user accepts, run `triage` again. Each ADR's `alternatives` are the candidates for rejected rules.
3. **Read every ADR in full,** amendments included, and the code where a fact names a default, a limit, an error code or an event name. A fact must be true **today**: when an ADR and the code disagree, the rule follows the code and you list the mismatch for the user (don't fix their ADR). When there's no code to compare with, say so: report those facts as **not verifiable**, never as "no mismatch".
4. **Propose concepts:** the areas the rules group into, each with a short prefix. Fit the number to the repo: a few for a handful of ADRs, up to about 20 for a large registry. Show them and let the user adjust before extracting.
5. **Extract the rules** (see **Writing rules** and **The format**), concept by concept.
6. **Run `archeion build`, then `archeion check`,** and fix every failure.
7. **Show the counts** (total and per concept), the mismatches and not-verifiable facts you found, and anything you couldn't settle.
8. **Ask before adding `Rules:` lines** to the user's ADRs (it edits their files). If yes: add the lines (see **`Rules:` lines**), set `"rulesLinesFrom"` in `archeion.json` to the first ADR number that has them, and run `archeion build` and `archeion check` again until they pass. `triage` lists the units still without a line and every mismatch between a line and the events citing its heading.
   - **Offer the CI workflow** (template below).
   - **When the repo has a `package.json`, ask once:** install `@sabbz/archeion` as a devDependency pinned to 0.2.0 (faster, offline, locked in the lockfile), or keep using `npx`. Both are fine; don't push either. A repo without a `package.json` isn't asked.
   - **Commit the skill folders** `archeion skill` wrote (`.agents/skills/archeion/`, and `.claude/skills/archeion/` if it wrote one), so the team shares one version. To upgrade later: bump the version, run `archeion skill`, commit.
9. **Ask: one PR for everything, or one PR per concept?** When `Rules:` lines name rules from more than one concept, recommend one PR: a per-concept PR fails `check` until the others are in.
10. **Commit the work on the PR branch, then run `archeion check --record`** to write that commit and its date to `state.json`; commit `state.json` too. Open the PRs. Each PR body lists every rule (id, status, statement) and the open points: every unit `triage` listed either has rules or events, or is an open point with the reason it has none.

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
          npx --yes @sabbz/archeion@0.2.0 check $flags
```

`no-rules` is for an ADR edit that changes no fact but isn't cosmetic, such as rewording a decision without changing it (spacing, punctuation, case, link targets, `Rules:` lines and acceptance lines already pass on their own); `rules-moved` for rules moving to another registry. The label names are the repo's choice. A repo with the devDependency can run its install instead of `npx`.

## update

1. **Run `archeion triage --json`.** It compares each ADR with its version at the commit in `state.json` (or its recorded date when a squash merge removed it, and it says so) and lists each changed unit with its kind:
   - `added`: a new decision or amendment, usually new rules or new events;
   - `changed` (a value differs): usually an `amended` event, with `prev`;
   - `reworded` (same values): usually a `clarified` event, with `prev`, or nothing when the meaning is the same;
   - `cosmetic`: nothing;
   - `removed`, or a `status` change outside the units: the rules it decided are superseded, withdrawn or rejected;
   - changes outside the units (Context, Consequences): read them, but they rarely change a rule.

   The kinds guide you; only `cosmetic` and `status` are exact. Read each changed unit in full before you decide.
2. **For each changed unit, audit the registry.** Often the PR that changed the ADR already changed its rules, since `check` pairs them unit by unit. For each fact the change adds or changes:
   - no rule yet: add a **new rule**;
   - the rule's events don't cover the change: add the event (`amended`, `clarified`, `superseded`, `withdrawn`, `removed`, `corrected`, `reopened`);
   - the change is in force (merged code, or for a repo rule the merged PR that put it in force) and the rule has no `built` event for it: add the `built` event, with that PR as its ref, from `git log` and the PR history;
   - otherwise nothing.

   Never delete a rule or change an id. Every changed unit `triage` listed either gets rules or events, or is an open point in the PR body with the reason it has none.
3. **Run `archeion build`, commit the rule changes on the PR branch, then run `archeion check --record`.** It pairs the committed changes and moves `state.json` to that commit once everything passes; commit `state.json` and open one PR. When the audit found nothing to change, the PR holds only `state.json`, and its body says the registry was already in step.

## Writing rules

- **One fact per rule:** one default, one limit or one behaviour. If an ADR section holds three facts, write three rules and link them with `related`. A rule that also lists today's examples, or says both what something checks and what it makes, is two rules.
- **The statement** is one or two present-tense sentences saying what holds, with no why. The why goes in the events.
- **Ids** are `<prefix>.<kebab-slug>`, never changed. A renamed or moved rule gets a new id and keeps the old one in `aliases`.
- **Rejected rules** only for an alternative that answers a real "why don't you just…?". Say that question in the `why`. Smaller options stay in the ADR.
- **`built` events** come from `git log` and the PR history, never from memory. Without history, leave them out and list the rule as an open point.
- **Shipped versions are generated:** give a released rule `target: <version>` and run `archeion ship <version>` (it dates the event from the `v<version>` tag; with no tag, pass `--date`). Never type a `shipped` event or `since` by hand.
- **Keywords** come only from the vocabulary in `rules/keywords.json`, at most four per rule, narrow ideas first. A keyword that only repeats the rule's concept is noise. `init` leaves the vocabulary empty; tagging is a later pass the user asks for.

## The format

What `check` holds the registry to, from ADR 0003:

- **Files.** `rules/concepts.json` is an array of `{ "id", "prefix", "name", "description", "order" }`. Each concept's rules are an array in `rules/<concept id>.json`, named by the concept's id, not its prefix, and every id in it starts with that concept's prefix. `rules/keywords.json` is an array of `{ "id", "label", "definition", "aliases" }`.
- **Statuses and fields.**
  - `active`: released; has `since` and a `shipped` event (both generated by `ship`).
  - `decided`: has a `target`, the version it's planned for. "Merged but not released" is a `built` event on a `decided` rule, not a status.
  - `proposed`: may have a `target`, or leave it out until it's decided.
  - `withdrawn`, `rejected`, `superseded`: each needs its event; `superseded` also needs `supersededBy`. None has a `target`.
  - **Repo rules** (`repo: true`: CI, release process, layout) never have `since`, `target` or a `shipped` event. A repo rule is `active` once it has a `built` event, and `decided` before.
- **Events** are oldest first. Each has a `type`, a `date`, a `ref` and a one-line `why`; `amended` and `clarified` also need `prev`, the old wording, so the rule as it was can be read without the ADR.
- **Refs** must be something a reader can open:
  - `adr/NNNN#heading-anchor`, anchor required;
  - `<kind>/<name>#heading-anchor` for a document in a folder named in `sources` (the name is the file's leading number, or its file name without `.md`: `rfc/0001#kernel-config`, `plan/m4-devtools-release#scope`);
  - `#123`, `other-repo#123` or `owner/repo#123` for PRs and issues;
  - `vX.Y.Z` for tags.

  When a document has no heading for the decision, use the nearest anchor and note it as an open point. A fact decided in an RFC or a plan cites it directly; when an ADR later adopts it, the ADR gets its own event.
- **Which ref each event type takes:**

  | Event | Ref |
  | --- | --- |
  | `proposed` | an ADR, a source document, or a PR or issue |
  | `decided`, `clarified`, `amended`, `corrected`, `removed`, `rejected`, `withdrawn`, `superseded` | an ADR or a source document |
  | `built`, `reopened` | a PR or issue |
  | `shipped` | a tag (generated by `ship`) |

## `Rules:` lines

- In an ADR numbered at or above `rulesLinesFrom`, **every decision and every amendment** ends with `Rules: \`id\`, \`id\``, naming the rules it adds or changes. `check` fails on one without a line.
- **The units** are what `archeion triage` lists. Under the decision section (`## Decision`, `Decisions` or `Decision Outcome`, plus names under `adr.decision`): each numbered `###` heading when there are any; otherwise each numbered item with a bold lead (`1. **…**`) directly under the section; otherwise each other `###` heading, holding the items inside it. Text before the first `###` is a unit of its own, and a section with no structure is one unit. Headings for consequences, confirmation, pros, cons or alternatives are not units. Every heading whose text says "amended" or "clarified" is a unit of its own, up to the next heading of the same or a higher level.
- An amendment written as an inline note rather than a heading belongs to the decision it sits in: that decision's line names its rules too.
- **The line and the events agree,** both ways, for every heading unit: each rule on the line has an event citing the heading, and each rule with an event citing the heading is on the line. `check` fails on a mismatch; `triage` lists them.
- When a unit names a rule it doesn't decide (a milestone note, a pointer elsewhere, a rule another ADR decided), put it on a line of its own marked ``Rules: (bears on) `id` ``; such a line needs no event citing the heading. A unit can have both kinds of line. When a unit adds or changes no fact of its own, name the rule it bears on most directly this way, and list it as an open point.
- When two rules come from the same spot, list both ids on one line. A `Rules:` line inside a code fence doesn't count. Source documents take no `Rules:` lines.

## Working in parallel

When the registry is large, split extraction across subagents **one concept each**, grouping concepts that share ADRs into the same agent so two agents don't edit the same decision. Every PR regenerates `rules/README.md`: when merging several, merge the base in and re-run `archeion build`, never hand-merge it.

## Before you finish

- `archeion check` passes.
- Every unit `triage` listed is accounted for: rules, events, or an open point with its reason.
- Every open point is in a PR body, not only in your reply.
- You report the PR links, the counts, the ADR-vs-code mismatches, and the facts you couldn't verify.
