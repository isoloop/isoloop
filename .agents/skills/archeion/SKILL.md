---
name: archeion
description: Turn a repo's decision records (ADRs) into a registry of facts with history, keep it in step as ADRs change, and build interactive views of it. Use for /archeion init, update, run or build, or when the user asks to extract, update or view the rules behind their ADRs.
metadata:
  archeion-version: "0.1.0-next.1"
  archeion-fingerprint: "sha256-223dec1982c282bda35388e514ac5d18312a0c4fc4bce4f9127bacafafaccb7c"
---

# Archeion

Archeion keeps a **registry of rules**: one fact per rule, each with a history of typed events, extracted from the repo's ADRs. You do the reading and judging. The `archeion` command does everything exact. Never hand-write what it generates: the rules `README.md`, the site, `shipped` events and `since`.

## Running the CLI

This skill is from Archeion 0.1.0-next.1, and runs the CLI of the same version:

- When the repo has it installed (`node_modules/.bin/archeion` exists), run that: `node_modules/.bin/archeion <command>`, or the package manager's `exec`.
- Otherwise run `npx @sabbz/archeion@0.1.0-next.1 <command>`, always with that exact version, never the latest. It adds nothing to the repo.

The CLI needs Node 22.12 or later. Check with `node --version` first. Without it, stop and tell the user: never do the CLI's work by hand, since the result would differ from CI's.

Below, `archeion <command>` means whichever of the two applies.

The layout, the commands and the format are fixed by Archeion's ADRs: [0002](https://github.com/sabbz-dev/archeion/blob/v0.1.0-next.1/docs/adr/0002-commands-and-layout.md) (commands and layout) and [0003](https://github.com/sabbz-dev/archeion/blob/v0.1.0-next.1/docs/adr/0003-the-registry-format.md) (the format). Read them before acting.

## The CLI

| Command | Use |
| --- | --- |
| `archeion build [--out <dir>] [--base <path>] [--specimen]` | Writes `rules/README.md` and the site (`web/index.html`, `web/rules.json`). Run it after every registry change. |
| `archeion check [--base <rev>] [--no-rules] [--rules-moved] [--record]` | Validates the registry, and pairs ADR changes with rule changes since the commit in `state.json` ([ADR 0007](https://github.com/sabbz-dev/archeion/blob/v0.1.0-next.1/docs/adr/0007-pairing-adr-changes-with-rule-changes.md)). Run it before you show or commit anything; exit code 0 means it passed. `--record` writes `HEAD` to `state.json` after a pass. |
| `archeion serve [--port <n>]` | The site on localhost, port 2724 or the next free one, rebuilt on change. |
| `archeion ship <version> [--date YYYY-MM-DD] [--dry]` | Marks the rules targeting `<version>` as shipped. Try `--dry` first. |
| `archeion skill [--dir <path>] [--force]` | Installs or updates this skill in `.agents/skills/archeion/`, and in `.claude/skills/archeion/` when the repo uses Claude Code. It refuses to replace a copy someone edited, unless `--force`. |

Every command except `skill` takes `--root <dir>`, and every command rejects flags it doesn't know (exit code 2). Without `--root`, it finds the folder from `archeion.json`: `.archeion/` first, then the one in the repo.

## Commands

- **`/archeion init`**: once per repo. Stop and suggest `update` if `archeion.json` already exists, unless the user passed `--force`.
- **`/archeion update`**: bring the registry up to date with ADR changes since the commit in `state.json`.
- **`/archeion run`**: run `archeion serve` in the background and give the user the URL it prints.
- **`/archeion build`**: run `archeion build` with the user's `--out` / `--base`, and report where the site is.

## init, step by step

1. **Find the ADRs.** Look for `docs/adr`, `doc/adr`, `adr`, `docs/decisions`; ask if none or several. Ask where the Archeion folder goes (default `.archeion/`), and create it with:
   - `archeion.json`: `{ "title": "<Repo> rules", "adrDir": "<adr folder>", "github": { "owner": "<owner>", "repo": "<repo>" } }`, plus `"rulesLinesFrom": "0001"` if the user wants `Rules:` lines (step 7), and `"sources": { "rfc": "docs/rfcs", "plan": "docs/plans" }` for any folders of RFCs, plans or other decision documents the rules should cite;
   - `rules/concepts.json` and one `rules/<concept>.json` per concept;
   - a `.gitignore` line for `<folder>/web/`.
2. **Read every ADR in full,** amendments included, and the code where a fact names a default, a limit or an error. A fact must be true **today**: when an ADR and the code disagree, the rule follows the code and you list the mismatch for the user (don't fix their ADR).
3. **Propose concepts:** 8–20 areas the rules group into, each with a short prefix. Show them and let the user adjust before extracting.
4. **Extract the rules** (rules below), concept by concept.
5. **Run `archeion build`, then `archeion check`,** and fix every failure before showing anything.
6. **Show the counts** (total and per concept), the mismatches you found, and anything you couldn't settle. Then ask: **one PR for everything, or one PR per concept?**
7. **Ask before adding `Rules:` lines** to the user's ADRs (it edits their files). Offer the CI workflow that runs `archeion check`; its checkout needs the full history (`fetch-depth: 0`).
   - **When the repo has a `package.json`, ask once:** install `@sabbz/archeion` as a devDependency pinned to 0.1.0-next.1 (faster, offline, locked in the lockfile), or keep using `npx`. Both are fine; don't push either. A repo without a `package.json` isn't asked.
   - **Commit the skill folders** `archeion skill` wrote (`.agents/skills/archeion/`, and `.claude/skills/archeion/` if it wrote one), so the team shares one version. To upgrade later: bump the version, run `archeion skill`, commit.
8. Run `archeion check --record` to write the current commit and its date to `state.json`, then open the PRs. Each PR body lists every rule (id, status, statement) and the open points.

## update

1. Read `git log <state.commit>..HEAD -- <adr folder>`; if that commit is gone, use its date and say so.
2. For each changed ADR, decide per fact: a **new rule**, or an event on an existing one (`amended`, `clarified`, `superseded`, `withdrawn`, `removed`, `corrected`, `reopened`). Never delete a rule or change an id.
3. Run `archeion build` and commit the rule changes on the PR branch. Then run `archeion check --record`, which pairs the committed changes and moves `state.json` to that commit once everything passes; commit `state.json` and open one PR.

## Writing rules

- **One fact per rule:** one default, one limit or one behaviour. If an ADR section holds three facts, write three rules and link them with `related`.
- **The statement** is one or two present-tense sentences saying what holds, with no why. The why goes in the events.
- **Ids** are `<prefix>.<kebab-slug>`, never changed. A renamed or moved rule gets a new id and keeps the old one in `aliases`.
- **Status** is one of: active, decided, proposed, withdrawn, rejected, superseded. "Merged but not released" is a `built` event, not a status. A `decided` rule has a `target`; a `proposed` one may leave it out until it's decided.
- **Rules about the repo itself** (CI, release process, layout) get `repo: true`: they're in force from their `built` event and have no versions.
- **Events** each have a type, a date, a ref and a one-line `why`. `amended` and `clarified` also need `prev`: the old wording, so the rule as it was can be read without the ADR.
- **Refs** must be something a reader can open: `adr/NNNN#heading-anchor` (anchor required), `<kind>/<name>#heading-anchor` for a source document named in `sources` (the name is the file's leading number, or its file name without `.md`: `rfc/0001#kernel-config`, `plan/m4-devtools-release#scope`), `#123`, `other-repo#123` or `owner/repo#123` for PRs and issues, `vX.Y.Z` for tags. When a document has no heading for the decision, use the nearest anchor and note it as an open point. A fact decided in an RFC or a plan cites it directly; when an ADR later adopts it, the ADR gets its own event. Source documents take no `Rules:` lines.
- **Rejected rules** only for an alternative that answers a real "why don't you just…?". Say that question in the `why`. Smaller options stay in the ADR.
- **`built` events** come from `git log` and the PR history, never from memory.
- **Shipped versions are generated:** give a released rule `target: <version>` and run `archeion ship <version>` (it dates the event from the `v<version>` tag). Never type a `shipped` event or `since` by hand. A rule built but not released stays `decided` with its `target`.
- **Keywords** come only from the vocabulary in `rules/keywords.json`, at most four per rule, narrow ideas first. A keyword that only repeats the rule's concept is noise.

## `Rules:` lines (when the user said yes)

- Each decision and each amendment in an ADR ends with `Rules: \`id\`, \`id\``.
- Add lines only to the decisions your rules come from. When two rules come from the same spot, list both ids on one line.

## Working in parallel

When the registry is large, split extraction across subagents **one concept each**, grouping concepts that share ADRs into the same agent so two agents don't edit the same decision. Every PR regenerates `rules/README.md`: when merging several, merge the base in and re-run `archeion build`, never hand-merge it.

## Before you finish

- `archeion check` passes.
- Every open point is in a PR body, not only in your reply.
- You report the PR links, the counts, and the ADR-vs-code mismatches you found.
