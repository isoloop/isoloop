# M9: Large-file editor

**Goal:** an online editor and parser for large files, built from a shell and two Module Federation remotes, an editor and a headless engine. It shows that teams can keep Module Federation and add Isoloop one remote at a time, and that a page stays responsive while a 60 MB file is parsed. The engine is swappable, so the same app later compares the TypeScript engine with the WASM, Rust and native ones on the same files. It's also the showcase for [M8 Watchers](m8-watchers.md).

**Why:** [M3g](m3g-federated-comparison.md) compared Isoloop with a host that loads another team's part by `import()`, with no Module Federation plugin. Most teams that combine parts use the plugin, so "can I keep my remotes?" has no answer on the site. A shop (the first version of this plan, 2026-11-26) answered only that. An editor also gives the later engines ([M5](m5-shared-memory-engine.md), [M15](m15-derived-topics.md), [M16](m16-native-runtimes.md)) one workload to be measured on, and gives Module Federation a real job: shipping a new engine without redeploying the shell.

**Done when:**

- `apps/editor` in `isoloop/web` opens, parses and queries NDJSON files of 1 to 200 MB, generated or dropped by the user, with a shell and two Module Federation remotes, each switchable between the main thread and an isolate;
- the three builds (decision 8) are measured on bench machine 1 and written up, whatever it shows (decision 15);
- the engine passes its conformance suite (decision 13);
- the architecture diagrams are drawn and checked against the code (decision 20);
- the site's features page, the "many teams" use and the isoloop README link to it.

**Depends on:**

- [M8 Watchers](m8-watchers.md) W1, for `useWatch`, `ctx.bus.watch` and `kernel.watch` ([ADR 0023](../adr/0023-watchers.md) and its 2026-11-26 amendment), published since `0.2.0-next.0` (tag `v0.2.0-next.0`). The app is built on `0.3.0`.
- [ADR 0027](../adr/0027-source-schemes.md), accepted 2026-12-02: source schemes in core and the `mf` scheme in `@isoloop/federation`, both in `0.3.0` (decision 16).
- [ADR 0012](../adr/0012-isolates-built-apart.md) (isolates built apart from the host) and [ADR 0018](../adr/0018-tools-for-agents.md) (`request` and `reply`, used for output pages).
- [ADR 0024](../adr/0024-derived-topics.md), *Proposed*, for the shape of the query plan (decision 13).
- `kernel.respond` (ADR 0030, written in its own PR; row L6), for `?engine=main` (decision 70).

**Touches:** `packages/host` (additive), `packages/protocol` (additive, a doc comment), `bench/bundle-size/` (additive), `e2e/webmcp.spec.ts` (additive), `docs/diagrams/` (additive)

**Ships:** as `editor-v0.1.0` in `isoloop/web`, built on `0.3.0` with `mf:` from the start, and announced with it if it's ready (the [releases table](roadmap.md#releases); moved from `0.2.0` on 2026-12-02). `0.3.0` doesn't wait for it. Later stages land as new `editor-v*` tags after the milestones in [Later](#later).

**Status:** the shop version was grilled 2026-11-26 (Q1–Q31). The first spike ran 2026-11-26 ([m9-spike.md](m9-spike.md), isoloop#471). On 2026-11-30 the example moved from the shop to this editor, grilled the same day (Q1–Q20, yes to all). The second spike ran 2026-11-30 ([m9-spike-2.md](m9-spike-2.md)): everything works on all three engines, and its changes were grilled 2026-12-02 (Q1–Q9, yes to all) and applied below (decisions 9, 10, 11, 15, 26 to 31). [ADR 0027](../adr/0027-source-schemes.md) was accepted on 2026-12-02, and the editor moved to `0.3.0` with it. The task list was written 2026-12-02 ([Tasks](#tasks)). The library rows, L1 to L7, merged by 2026-12-10, and A1 to A8 by 2026-12-19. A9 (bench run and write-up) and A10 (site, README and tag) are left.

## Decisions (2026-11-30, grilled; maintainer, yes to all)

The shop's decisions of 2026-11-26 are replaced by these, except those carried over in decision 14. The first spike's findings ([m9-spike.md](m9-spike.md)) apply as written.

### The app

1. **M9 becomes a large-file editor** (Q1). The shop is dropped. The host is the **shell** (layout, opening files, the status bar). Two Module Federation remotes: the **editor** (the UI) and the **engine** (a headless parser). Module Federation's job is to swap the engine: a new version, and later a WASM or Rust engine, ships as a new remote without redeploying the shell.
2. **The workload** (Q2; amended 2026-12-07, decision 39): NDJSON to JSON first: parse, validate, filter by field, count and group. It splits into chunks, it's the shape M15's plans work on, and it's easy to generate at 60 MB. Markdown to JSON comes later as a second engine; it's a tree, so harder to split, and a different comparison.
3. **The editor** (Q4): our own virtualised viewer, which renders only the visible lines, for the input and the JSON output; a query box where the transform is typed; and editing on small selections. Full editing of a 60 MB document (a piece table, undo) is out of this version. Typing in the query box while the engine parses is the responsiveness figure. No editor library.
4. **The query box** (Q18) takes a small pipe syntax that compiles to the plan: `level=error service=api` filters, `| count by service` groups, `| fields ts, msg` picks fields. No JavaScript eval, which keeps the CSP strict. Errors show inline as you type; the engine gets only valid plans.
5. **Test files** (Q5, Q19): a seeded generator makes NDJSON logs (timestamps, levels, services, messages, nested fields) at 1, 10, 60 and 200 MB. It runs in a headless isolate that writes straight to OPFS, so 200 MB never crosses the main thread, then publishes `file.opened`. You can also drop your own file; it never leaves the device. The two paths are measured apart. No large file is shipped with the site.

### Parts and builds

6. **Who builds what** (Q7):
   - **Shell (host):** React, built with Vite.
   - **Editor remote:** Preact, built with Vite, so two frameworks share the page and `shared` has a cost to show.
   - **Engine remote:** plain TypeScript, headless, built with Rsbuild with an ESM entry (`library: { type: 'module' }`, `output.module: true`), as the first spike found a `var` entry fails in a worker. React's `shared` list includes `react-dom/client` and `react/jsx-runtime` (the spike).
7. **Entries:** each remote exposes `./X` for the main thread and `./X.isolate` (`defineIsolate` around the same code). No main-thread placement is added to the library.
8. **Three builds** (Q8), from the same remotes:
   - **Native:** every remote on the main thread through Module Federation. The engine's parse blocks the page; that's the baseline.
   - **Native + worker:** the engine remote loaded into a hand-written worker, with no Isoloop, as M3g's `native-mixed` did. What a careful team writes.
   - **Isoloop:** the editor and the engine as isolates, with a mode switch per remote.

   Note (2026-12-13, decision 96): "no Isoloop" holds for the native shells, which carry no Isoloop code. The shared `./Editor` and `./Engine` remotes carry `@isoloop/bus` code for the app's topic definitions, which a native page loads and never uses; A9 gives its size.

### Data and topics

9. **A dropped file travels over the bus as a handle; the bulk data never does** (Q3, amended 2026-12-02, Q1 and Q2). The shell publishes the dropped `File` on `file.opened`, a memory topic with `last-n: 1` retention, and the engine reads it directly with `slice().arrayBuffer()` in 1 MB pieces, off the main thread. Structured clone hands over the handle, not the bytes, and the bus counts it as about 8 bytes, so it passes `maxRecordBytes` (the second spike: 2–7 ms from publish to delivery for 60 MB and 200 MB). There's no copy into OPFS by default: page reads come from the `File` through a line index of byte offsets, and a restarted engine gets the same `File` back from the log. A **"keep for later"** action copies the file into OPFS in the engine's worker with a sync access handle (about 0.2 s for 60 MB), so a reload can reopen it. The generator's files live in OPFS, and their `file.opened` carries `path` instead of `file` (decision 5). The bus carries the file's handle or path, the query, progress, stats, errors, the checkpoint and output pages. The shell's main-thread write to OPFS, which the first version of this decision chose, measured 3.1 s for 60 MB on Firefox and isn't used.
10. **The topics** (Q9):

    | Topic | Published by | Read by | Read with |
    | --- | --- | --- | --- |
    | `file.opened` (`{ id, name, size }` plus either `file`, a `Blob`, or `path`; memory, `last-n: 1`) | the shell, the generator | the engine | `subscribe` from `earliest` |
    | `query` (the current plan with its `planId` (decision 88), compacted under the key `'current'`) | the editor's query box | the engine | `subscribe` |
    | `parse.progress` (the open file's `id` and `size`, bytes, lines, `outputLines`, `outputBytes` and `planId` for the current plan's output (decision 88), `aggregate` when that plan has an aggregate (decision 78), ms, and `blocked`: `'open_elsewhere'`, `'no_space'` or `'failed'` when a parse stops, `'engine_down'` once the engine is down for good (decision 78); keyless, `last-n: 1`) | the engine; the shell, once the engine is down for good (decision 78) | the shell's status bar, the editor | `kernel.watch`, `useWatch` |
    | `parse.stats` (counts keyed by level, service, field; keyless, `last-n: 1`) | the engine | the editor's summary panel | `useWatch` |
    | `parse.errors` (line, reason, and the open file's `id` (decision 89)) | the engine | the editor's error list | `subscribe` from `earliest` (decision 89) |
    | `parse.checkpoint` (the last byte offset done, compacted under the key `'current'`) | the engine | the engine, after a restart | `subscribe` from `earliest`; `watch` once before the first open (decision 83) |
    | `results.page` (requestable) | the editor's viewer asks, the engine replies | the viewer | `request`, `reply` |
    | `file.keep` (requestable; `{ id }` in, `{ path }` or `{ refused }` out; decision 84) | the shell asks, the engine replies | the shell | `request`, `reply` |
    | `part.block` (which part to block, `'engine'` or `'editor'`, for decision 12's 3 s; memory; decision 95) | the shell | the engine, the editor | `subscribe` from `latest` |

    `parse.stats` changes thousands of times a second during a parse, so watchers skip most of it.

    `parse.errors` carries each file's first 100 lines with errors (decision 91); the count of all of them is on `parse.stats`. It is at-least-once (decision 81): a restarted engine can report some of them again (decision 27), and the error list keeps one entry per line, for the open file only (decision 89).

    Keys and retention follow decision 69: the two compacted topics use one fixed key, `CURRENT` in `editor-contracts`.
11. **Output in pages** (Q10, amended 2026-12-02): the engine writes its JSON output to OPFS (in memory where OPFS is missing, decision 28), and serves input pages from the `File` itself. The viewer asks for the lines it shows with `request` on `results.page` (`{ from, count }` in, those lines out), each page under 256 KiB. A scroll asks for a page and never loads the whole output.
12. **Crash and block** (Q11): the engine and the editor each have `block` (3 s) and `crash`. A crashed engine resumes from `parse.checkpoint`, and the write-up reports the bytes parsed again. A crashed editor leaves the shell working and comes back with its watched values filled from the snapshot. Decision 93 adds what crash means in the native builds, under `?engine=main` and under `?editor=main`, where the kernel doesn't supervise the part (2026-12-13).
13. **The engine's contract** (Q13): a TypeScript `Engine` interface (`open`, `parse` a chunk, `query` a plan, `page`) with a conformance suite, so the TypeScript engine now and the WASM, Rust and native engines later must give the same output on the same files. The query plan is shaped like ADR 0024's (filter, map, groupBy, aggregate). ADR 0024 is Proposed; if it changes, the example follows.

### Carried over from the shop

14. **Kept** (Q14), from the 2026-11-26 grilling:
    - each remote's mode set by URL parameters, with a reload, and `?read=watch|topic` for the messages figure;
    - a pool per remote, no placement switcher;
    - a strict CSP from the hosting guide, with the first spike's corrections: the remotes' origins in `worker-src`, sent as a header in dev and E2E, since a worker doesn't get the page's meta CSP. GitHub Pages can't send headers, so on the live site the workers run with no policy, and the write-up says so. *Amended 2026-12-24:* on GitHub Pages the editor's three build pages carry no meta CSP either, like the other example apps (the site's own pages carry one). So on the live site the editor's pages and their workers both run with no policy, and the write-up says so (row A9);
    - the site's design tokens, light and dark;
    - smoke and mode-switch specs on Chromium, Firefox and WebKit, `test.fail` with a note where an engine can't;
    - one post covering Module Federation and watchers, in the `0.3.0` announcement if ready, otherwise at `editor-v0.1.0`.

    **Dropped:** the shop's catalogue, the cart modal and the host's dialog shell, the `catalogue` isolate, and the "three teams" story.

    *Amended 2026-12-15:* see decision 100.

### Measured

15. **The first version measures** (Q12), on bench machine 1, Chromium and Firefox, at 1, 10, 60 and 200 MB, 5 rounds, the three builds:
    - parse time
    - typing latency in the query box during a parse
    - late frames while scrolling the viewer during a parse
    - main-thread CPU and CPU across all threads
    - peak memory
    - time to the first output rows
    - the file hand-off (amended 2026-12-02, Q9): the `File` over the bus, the engine's first pass reading it, the "keep for later" copy, and the generator writing to OPFS; the main-thread write is shown once in the write-up, with the second spike's figures, as the path not taken
    - page-read latency during a parse, p50 and p95
    - the engine's restart time and the bytes parsed again
    - messages with `useWatch` against `useTopic` on `parse.stats`

    Note (2026-12-13, decision 96): the generator's writes and the "keep for later" copy are measured in the Isoloop build only, since both need the kernel (decisions 5 and 84) and the native builds don't have them.

### Wiring

16. **Source schemes** (amended 2026-12-02): isolate mode loads each remote with `src: 'mf:<remote>/<expose>'`, through a **source scheme** registered in `KernelConfig.sources` and the `mf` scheme from a new `@isoloop/federation`, `@experimental`, behind our own interface with conformance tests ([ADR 0027](../adr/0027-source-schemes.md), accepted 2026-12-02). The first spike found that `mf:` can't be resolved to a URL in the host's loader, so a scheme's loader module runs in the worker in place of `import(src)`. Both ship in `0.3.0`, and so does the editor, so it uses `mf:` from its first tag. The app's own bootstrap (the first spike's wiring) stays in the editor's README as the way to load a remote without the scheme. This replaces the shop's plan of the bootstrap first and `resolveRemote` later.

### Where it lives

17. **Names** (Q15): `apps/editor`, tagged `editor-v*` from `editor-v0.1.0`, with an "Editor" tab on `/examples/` and its figures in `example.json`. This plan was `m9-module-federation.md` until 2026-11-30.

### Diagrams, write-up and site

18. **Archify diagrams** in `apps/editor/architecture/`, one per build, with a drift test against the app's placement, and a sequence diagram of the bootstrap wiring; the `mf:` sequence diagram goes in the library's `docs/diagrams` with the hook.
19. **The write-up** next to the app, in the results layout: findings first, then the tables, then collapsed details. It reports the costs as plainly as what's contained, says which Module Federation features carry over (remotes, versions, `shared` for downloads) and which don't (singleton state, React DOM components not ported to an adapter), says where the bus stops (bulk data goes through OPFS), and explains why stats and progress use watchers and errors use `subscribe`.
20. **The diagrams are checked:** each diagram's thread and pool counts are tested against the code, as plant's are.
21. **Site and README:** a "Works with Module Federation" section on the features page, a measured sentence on the "many teams" use, and a README line linking to the editor.

### The second spike

22. **Before the task list** (Q16), on `0.2.0-next.N`, in an Isoloop worker on Chromium, Firefox and WebKit:
    - writing 60 MB to OPFS from the shell, and how long it takes;
    - a sync access handle reading chunks in the engine's worker;
    - whether a record holding a `File` passes the bus's size estimate;
    - `request` and `reply` page reads under 256 KiB while a parse runs.

    The spike runs on a throwaway branch in `isoloop/web`, `spike/m9-editor-opfs`, and is written up in `docs/plans/m9-spike-2.md` as a PR to the maintainer.

### Order

23. **The first spike's write-up** (Q17): isoloop#471 merges once approved, with a line at the top saying the example moved to the editor on 2026-11-30.
24. **Derived topics in `0.4.0`** (2026-11-30): [M15 Derived topics](m15-derived-topics.md) ships in `0.4.0`, next to M5, whose toolchain its Rust engine needs. Its TypeScript engine can be built before. The editor's query plan becomes a derived topic then (see [Later](#later)).
25. **The order** (Q20):
    1. #471: review, the note, merge;
    2. this plan, the roadmap, the plans index and the history, as one PR to the maintainer;
    3. the second spike (done 2026-11-30, grilled 2026-12-02);
    4. the source-schemes ADR, from both spikes ([ADR 0027](../adr/0027-source-schemes.md), accepted 2026-12-02);
    5. the task list.

### From the second spike (2026-12-02, grilled; maintainer, yes to all)

26. **Parse slices of at most 10 ms** (Q3). The engine yields after each, so page replies stay near 25–50 ms during a parse (100 ms slices measured 155–320 ms). It's a line in the `Engine` contract (decision 13), so later WASM and Rust engines keep it and the comparison stays fair.
27. **Restart without a copy** (Q2): a crashed engine subscribes to `file.opened` from `earliest`, gets the same `File` back and resumes from `parse.checkpoint`. A reload loses a file that wasn't kept for later, since memory topics don't survive a reload, and the page says so.
28. **Where OPFS is missing** (Q4), as in WebKit's temporary sessions and maybe private windows: dropped files still work (decision 9); the generator writes to memory, capped at 60 MB; output is kept in memory, capped at 60 MB, above which the viewer shows stats and errors but no output pages, with a message (decision 79); "keep for later" is hidden. WebKit's E2E runs in a persistent profile, plus one spec in a temporary session for this path. "60 MB" in this decision is 60 MiB (62,914,560 bytes) of UTF-8, one constant shared with the generator's cap in A6 (amended 2026-12-09).
29. **Space** (Q5): the generator and "keep for later" check `navigator.storage.estimate()` first and refuse with a clear message (WebKit's quota measured about 1 GB, Chromium's and Firefox's about 11 GB). Sizes stay 1, 10, 60 and 200 MB. "Clear stored files" empties `editor/`, which is kept apart from the bus's `isoloop/topics/`.
30. **A second tab** (Q6): the engine opens a sync access handle only while it reads or writes. If opening fails because another tab holds the file (`NoModificationAllowedError` on Chromium and Firefox, `InvalidStateError` on WebKit), the editor says the file is open in another tab and offers to read a copy. The status bar shows `bus:durability_degraded`.
31. **Contracts with `jitless: true`** (Q7): the editor's contracts call `z.config({ jitless: true })`, so Zod never probes `new Function` and Firefox logs no CSP violation. The guide side is isoloop#555. The two bus points the spike found, a `Blob` counted as a handle and a retained record keeping its file alive, are isoloop#556 and #557 for `0.3` (Q8); neither blocks the editor.

## Tasks

From the decisions above; one PR per row. The library rows (L) ship in `0.3.0`; the app rows (A) build `editor-v0.1.0` on `0.3.0-next.N` and tag it after `0.3.0`. Nothing starts before `0.2.0` is out. The steward reviews every PR; the maintainer reviews the ones marked so.

| # | Task | Repo | Files | Tests | Depends on | Review |
| --- | --- | --- | --- | --- | --- | --- |
| L1 | **Source schemes in core** (ADR 0027, points 1 to 4, 10): `KernelConfig.sources`; scheme names and the reserved list (`invalid_config`); an unknown scheme fails `spawn` with `invalid_manifest`; the host's loader passes a scheme `src` through and sends the loader URL and data in `init`; the bootstrap imports the loader module once per worker and calls `load(rest, data)`; a loader that throws is the existing load failure; TSDoc, `@experimental` | isoloop | `packages/host/src/kernel/loader.ts`, `packages/host/src/kernel/kernel.ts`, `packages/protocol/src/messages/isolate.ts`, `packages/runtime/src/bootstrap.ts` | unit: names, reserved names, unknown scheme, `init` carries the loader, data that isn't cloneable is refused at `createKernel`; browser: an isolate loaded through a test scheme, alone and in a pool (one import per worker), and a throwing loader restarts like a failed import | ADR 0027 | Maintainer (new public API) |
| L2 | **`source` in the inspection feed** (point 11): `source: { scheme, detail }` on a scheme-loaded isolate's row; the devtools panel shows it | isoloop | `packages/protocol/src/messages/control.ts`, `packages/host/src/inspect/inspect.ts`, `packages/devtools/src/views/` | unit on the feed; the devtools E2E shows a scheme isolate's source | L1 | Steward |
| L3 | **`@isoloop/federation`** (points 5 to 9): `mfSource`, `defineMfLoader`, `createRemoteLoader` over a pinned `@module-federation/runtime`; one federation instance per worker; the ESM-only refusal; errors naming the remote, the expose and the entry; the dev warning for a shared module the loader doesn't provide; `?isolate` for the loader entry under `@isoloop/vite`; a new package, published per web ADR 0004 (changeset, npm trust entry by the maintainer) | isoloop | `packages/federation/` (new), `packages/vite/src/` if `?isolate` needs it | conformance suite against a fake remote; browser on three engines against two fixture remotes built in CI, Vite and Rsbuild (ESM entry), plus a `var`-entry fixture for the refusal; two members of one pool share one instance | L1 | Maintainer (new package) |
| L4 | **Docs:** a Module Federation guide page (when to use it, the loader entry, the shared lists for React and Preact, the CSP with origins in `worker-src` and as a header, limits); the package README, which documents the provided-module list, the `{ version, import }` shape and the caveat that subpaths may carry their own versions (decisions 53, 58); `map.json`; the `jitless` note for strict CSP (#555) | isoloop | `docs/guide/`, `packages/federation/README.md` | `docs:check` | L3 | Maintainer (docs) |
| L5 | **Vite's preload helper in an isolate** (decision 66, [#634](https://github.com/isoloop/isoloop/issues/634)): reproduce in a browser test first, headless isolates included; then fix it in `@isoloop/vite`, so a lazy `import()` whose chunk has imports or CSS runs in an isolate built inside a Vite app | isoloop | `packages/vite/src/` | browser: an isolate with a lazy import whose chunk has its own imports, and one with CSS, in a Vite app, and a headless isolate with the same; the federation guide's loader example (`import: () => import('preact')`) runs in the test | L3 | Steward |
| L6 | **`kernel.respond`** (decision 70, ADR 0030): the host answers a requestable topic on a bus connection of its own, with the existing `reply` message; `no_responder` counts host responders; `off()`; respond connections bound first after a bus restart; handlers run at once, committed up to the oldest one still running; TSDoc, `@experimental`; the guides; the `amended` events of `agent.no-responder` and, if its statement changes, `bus.host-subscriptions`, and `0.3.0`'s version PR checks none is left; the `built` event of the new rule | isoloop | `packages/host/src/kernel/kernel.ts`, `packages/host/src/bus/controller.ts`, `packages/protocol/src/errors/errors.ts` (a doc comment), `docs/guide/`, `.archeion/rules/` | host tests: the topic checks and their order; a second `respond` on a topic; an agent-exposed topic; a throwing handler; `off()` with handlers running; a bus crash mid-request for a host caller and an isolate caller; a responder registered after the isolate; a persistent topic, where the caller gets its answer; one handler that never settles | ADR 0030; L7; decision 76's second fix, if that fault is real | Maintainer (new public API) |
| L7 | **Same-id respawn before the bus loads** (decision 74, isoloop#648): reproduce it in a bus server test (an attach, a detach and an attach for one id before boot) and a host test; then fix it in the bus server. The fix keeps control messages replayed in the order they arrived. Both tests fail before the fix. If the host test still loses records after it, the row stops there and isoloop#648 stays open. A patch changeset for `@isoloop/bus`. After the merge, the bus server test runs against `release/0.2` | isoloop | `packages/bus/src/server/`, `packages/host/src/` (a test) | the two tests | none | Steward |
| A1 | **The app's skeleton:** `apps/editor` with the shell (React, Vite) and two remote projects, the editor (Preact, Vite) and the engine (TypeScript, Rsbuild with an ESM entry); `./X` and `./X.isolate` entries; the contracts (decision 10's topics, `jitless: true`); the CSP sent as a header in dev and E2E, with the remotes' origins in `worker-src`; per-remote mode by URL parameters; a pool per remote; the worker loader provides `preact`, `preact/hooks` and `preact/jsx-runtime` as `{ version, import }`, and the shell's `preact` dependency moves with the editor remote, and the shell and the editor remote pin one exact `preact` version; the smoke spec asserts that no `mf:` warning is printed (decisions 53, 58, 60); a smoke spec on three browsers, WebKit in a persistent profile | web | `apps/editor/` | smoke spec, three browsers | L1, L3 on a `0.3.0-next.N` | Maintainer (the CSP and the app's structure every row builds on) |
| A1b | **StrictMode in the shell** (decision 74): StrictMode around the shell, a development build served in E2E, and the shell README loses its StrictMode limit | web | `apps/editor/shell/` | `e2e/strict-mode.spec.ts`: four mode pairs, three browsers | A1; L7 on a `0.3.0-next.N` | Steward; maintainer (README) |
| A2 | **The `Engine` contract and its conformance suite** (decision 13, 26): `open`, `parse` in slices of at most 10 ms, `query` a plan shaped like ADR 0024's, `page`; fixtures at 1 and 10 MB with expected output, defining `reparsedBytes` (decision 43), with `checkPlan` refusing a non-finite `eq` (decision 63), and the output rules of decisions 40 to 47; the `parse.stats` cap (decision 72), in its own PR before A3 (isoloop/web#407) | web | `apps/editor/engine/src/contract/` | the suite itself, run against a stub engine: strict comparison, empty counts, group order, source-text output (floats, exponents, integers above 2^53), non-scalar group keys, two crashes in a row; the cap: a hand-written file where the 256th key falls mid-line, with keys of 64 and 65 units, and a generated wide 1 MB file whose three maps are full at the crash checkpoint | none (a stub engine in its own folder) | Maintainer (the contract later engines must keep) |
| A3 | **The TypeScript engine:** reading the `File` in 1 MB pieces (decision 9); the line index of byte offsets; NDJSON parse with stats, errors and the checkpoint, and `reparsedBytes` in progress after a resume (decision 43); output to OPFS, or to memory capped at 60 MB (decision 28); `results.page` replies from the `File` or the output, through `EditorBus.respond` (decision 71); restart from `parse.checkpoint` (decision 27); a sync access handle opened only while reading or writing, with the second-tab message (decision 30) | web | `apps/editor/engine/src/` | the A2 suite; unit on the index and the checkpoint; E2E: crash mid-parse resumes, two crashes in a row never move the checkpoint back (decision 45), a second tab gets the message | A1, A2 | Steward |
| A4 | **The query box:** the pipe syntax (`field=value`, `\| count by`, `\| fields`) compiled to the plan, errors shown inline, only valid plans published to `query`; no eval; a bare number is a number, `true`, `false` and `null` are themselves, a quoted literal is a string (decision 40); a bare value that starts with `'` or contains `,` is refused with "quote it" (decision 63). A4 shipped the parser and compiler; the input, with its inline errors and publishing, moved to A4b (2026-12-12) | web | `apps/editor/editor/src/query/` | unit: parser and compiler, literal typing, error positions | A2 | Steward |
| A4b | **The query box's input:** a text field that compiles as you type, shows the error inline, and publishes only valid plans to `query`, each with `withPlanId`, once typing pauses briefly (decision 90; A4b chooses the delay) | web | `apps/editor/editor/src/query/`, `apps/editor/editor/src/remote/`, `apps/editor/shell/e2e/` | unit: an invalid query publishes nothing, and quick keystrokes publish one plan; E2E: a typed query changes the output | A4, A5b | Steward |
| A5a | **The input viewer:** a virtualised list that renders only the visible lines; asks for pages with `request` on `results.page` as you scroll; keeps scrolling smooth during a parse; knows the open file from the `id` on `parse.progress` (decision 85); past the height cap its scroll range follows the file's bytes (decision 86), and a new file starts at its top (decision 87) | web | `apps/editor/editor/src/viewer/`, `apps/editor/editor/src/remote/` (the entries mount the viewer and pass it `request`), `apps/editor/contracts/src/` (`EditorBus.request`, the `id` and `size` on `parse.progress`), `apps/editor/engine/src/remote/` (the id and `size` on each progress record), `apps/editor/shell/e2e/` | unit: the page cache, and a new id drops it; E2E: scroll a 200 MB file during a parse; page requests stay under 256 KiB; a second file whose first count is at or above the first's, and an empty one, each show their own lines; unit: an offset keeps its line as the file grows; E2E: Home, End and the wheel during a parse past the cap, in an isolate and on the main thread, and the page's own scroll position doesn't move; unit: a pixel of scroll passes at most a screen of lines; unit and E2E: a file of a few very long lines then many short ones, and the reverse, reach every line, and End shows the last screen after the parse | A3 | Steward |
| A5b | **The output viewer and panels:** the output in the same virtualised list; the summary panel (`useWatch` on `parse.stats`), showing the `other` counts (decision 72); the error list (`subscribe` on `parse.errors` from `earliest`, one entry per line: the topic is at-least-once, decision 81; only the open file's entries, decision 89); the message when output is over the in-memory cap (decision 79); the output's scroll range (decision 88) | web | `apps/editor/editor/src/viewer/`, `apps/editor/editor/src/panels/`, `apps/editor/editor/src/remote/`, `apps/editor/contracts/src/` (with the `id` on `parse.errors`), `apps/editor/engine/src/remote/` (with the `id` on each `parse.errors` record), `apps/editor/engine/src/contract/`, `apps/editor/engine/src/ts/`, `apps/editor/engine/src/stub/` (`outputBytes`), `apps/editor/editor/src/query/` (the `planId`), `apps/editor/shell/src/` (test fixtures), `apps/editor/shell/e2e/` | E2E: the summary fills during a parse; errors list; the over-cap message; the summary shows `other` when a map is full; unit: an output offset keeps its line as the output grows past 200,000 lines; E2E: a new query starts the output at its top; unit: a plan changed after the parse reaches every output line past 200,000; E2E: End shows the last output line after the parse, under and over 200,000 lines; unit: the error list drops entries for another file id; E2E: a restarted editor lists the open file's first 100 errors again, mid-parse too; unit: a list short of the file's first 100 once the parse is done says so | A5a | Steward |
| A6 | **Opening files:** drop or pick a file, published as a `File` on `file.opened` (memory, `last-n: 1`); the seeded generator isolate writing 1 to 200 MB to OPFS, or to memory capped at 60 MB without OPFS; "keep for later" (a request on `file.keep`, the copy in the engine's worker; decision 84); storage checks with `navigator.storage.estimate()`; "clear stored files" (decisions 5, 9, 28, 29, 84); each open gets a fresh `file.opened` id, and A6 removes the output files of tabs that have closed or crashed (decision 77); the generator's memory cap is decision 28's constant; the shell's status bar on `kernel.watch('parse.progress')` and `bus:durability_degraded` | web | `apps/editor/shell/src/`, `apps/editor/generator/`, `apps/editor/contracts/src/` (the `file.keep` topic and the engine's grant), `apps/editor/engine/src/remote/` (the keep handler) | unit: a keep request answered with a path, each refusal code, and the same request twice makes one copy; E2E: drop, generate, keep and reopen after reload; the temporary-session WebKit spec for the no-OPFS path | A3 | Steward |
| A7a | **The main-thread engine's pages and the writer worker** (decision 92): `?engine=main` answers pages through `kernel.respond`, registered before the editor isolate starts (decisions 70, 71); the writer worker that writes output to OPFS from the main thread (decision 80) | web | `apps/editor/` | the writer worker on `?engine=main`: output written and paged, a second tab gets decision 30's message, and a full quota gives `no_space`. The same three on the plain native build are in A7b, which builds it | A4b, A5b, A6; L6 on a `0.3.0-next.N` | Steward |
| A7b | **The two native builds** (decisions 8, 68, 92): plain native (every remote on the main thread) and native with a hand-written worker for the engine; they pass the open file's id and size, and the output's `outputLines`, `outputBytes` and `planId`, with progress (decisions 85, 86, 88), the file's id with each error (decision 89), and only each file's first 100 errors (decision 91) | web | `apps/editor/` | E2E on each native build: a parse completes and its pages and errors show; the writer worker on the plain native build: output written and paged, a second tab gets decision 30's message, and a full quota gives `no_space`; a check on the built files that the native shells carry no Isoloop code (decision 96) | A7a | Steward |
| A7c1 | **Block and crash** (decisions 12, 93, 95, 97): `block` per remote: on `part.block` in the Isoloop build (decision 95), and called directly in the native builds, over `postMessage` for the worker (decision 68); `crash` per remote: `kernel.inspect().kill(...)` in the Isoloop build (decision 95), and as decision 93 says where nothing supervises the part; the shell's README names `kill` as `@experimental` (decision 95); `?editor=main` and `?engine=main` stay switches inside the Isoloop build (decision 68) | web | `apps/editor/` | E2E per build: block and crash behave as decisions 12, 93 and 97 say, with the stop message once the restart limit is met | A7b | Steward; maintainer for new strings (the controls' labels and messages approved 2026-12-13, decision 97; the stop reasons and the boundary's message approved 2026-12-14, decision 98) |
| A7c2 | **`?read=`, the metrics strip and the build links** (decisions 14, 94, 96, 99): `?read=watch\|topic` in the Isoloop build, with the count of values shown (decision 99); the metrics strip (decision 94), with decision 99's number formats; the status bar's "Build:" label is followed by the three build names, the current one as text and the other two as links, as in the plant dashboard's build switch (decisions 96 and 99); the tab titles use the same names | web | `apps/editor/` | E2E per build: a parse completes, the strip shows its figures, and the two build links open the other builds; E2E on the Isoloop build: `?read=topic` reads `parse.stats` with `useTopic`, and the count shows with either reader | A7c1 | Steward; maintainer for new strings (the strip's labels approved 2026-12-13, decision 97; the count, the KiB forms and the tab titles approved 2026-12-14, decision 99) |
| A7c3 | **The end of the E2E hook** (decisions 82, 97, 99): removes `editorE2E`, so the specs open files and crash parts with the page's controls and run on the build that ships; the cases with no control go, and their unit tests stay, with a new one for two crashes in a row (decision 99) | web | `apps/editor/shell/`, `apps/editor/engine/` (a test) | the specs pass on a build with no hook | A7c2 | Steward |
| A8 | **Archify diagrams** (decisions 18, 20, 99): one per build plus the start-up sequence (decision 99), in `apps/editor/architecture/`, with a drift test against the app's placement; the library's `mf:` sequence diagram in `docs/diagrams`, with its drift test | web, isoloop | `apps/editor/architecture/`, `docs/diagrams/` | the drift tests | A7c2 (web), L3 (library) | Steward |
| A9 | **Bench run and write-up** (decisions 15, 19): bench machine 1, Chromium and Firefox, 1 to 200 MB, 5 rounds, the three builds; the write-up in the results layout next to the app; the write-up says which builds write output through a worker, with its extra hop per write and per output page (decision 80). For `useWatch` and `useTopic` on `parse.stats`, the write-up gives the values each reader showed (the page's count, decision 99) and the records and messages each received, from the kernel's inspection feed, and reports the gaps a lagging reader gets (`last-n: 1`, decisions 69 and 73) next to them. The write-up also says what each native page loads from the shared remotes and never uses, the `@isoloop/bus` code behind the topic definitions, with its measured size. It reports the generator's writes and the "keep for later" copy for the Isoloop build only and says why, as decision 93 does with "no restart" (decision 96). The write-up says that on the live site the editor's pages and their workers run with no Content Security Policy, since GitHub Pages can't send headers and the pages carry no meta CSP (decision 14). It names the policy the measured runs were served under and links the hosting guide | web | `apps/editor/comparison/` | — | A7c2 | Maintainer (the write-up) |
| A10 | **Site, README and tag** (decisions 14, 17, 21): the "Editor" tab on `/examples/` with `example.json`; the tab says that the editor runs with no security policy on the live site (decision 14); if [isoloop/web#517](https://github.com/isoloop/web/issues/517) is still open then, it also says what a bus crash loses; the "Works with Module Federation" section on the features page and the measured sentence on the "many teams" use; the isoloop README line; `editor-v0.1.0` after `0.3.0`, on the maintainer's word; the post (decision 14) | web, isoloop | `apps/site/`, `apps/editor/example.json`, `README.md` | the site's checks | A9, `0.3.0` | Maintainer (copy, tag) |

L1 and A2 can run in parallel; A4 alongside A3; A5a and A6 in parallel after A3, then A5b, then A4b. The app builds against `0.3.0-next.N` until `0.3.0` is published. Web apps take their Isoloop versions from one `isoloop` catalog, so the app's pin moves with the site's at the release (the examples match the live docs; decision 67). L6 follows ADR 0030 and L7; A1b follows A1 and L7; A7a also waits for L6 on a `0.3.0-next.N`, then A7b, then A7c1, then A7c2, then A7c3.


### Decisions on the task list (2026-12-03, grilled; maintainer, yes to all)

32. **The `Engine` contract stays in the app** (Q1), unpublished, in `apps/editor/engine/src/contract/`. When M15 Derived topics lands in `0.4.0`, the editor's `query` moves onto `@isoloop/derive`'s engine interface, which becomes the published contract for plans; `open`, `parse` and `page` stay the app's own unless someone asks to write engines outside it.
33. **The viewer is two tasks** (Q2): A5a, the input viewer and its virtualised list, then A5b, the output viewer and the panels on the same list.
34. **Reviews** (Q3): the maintainer reviews L1, L3, L4, A1, A2, A9 and A10; the steward alone the rest. Rows added later carry their review in the table.
35. *(Removed 2026-12-09: the plan doesn't record who builds a row.)*

### Starting the work

*Note (2026-12-24):* the work started on 2026-12-07; this section is kept as written.

For whoever picks this up, after `0.2.0` is published:

1. **Read first:** this plan (decisions and tasks), [ADR 0027](../adr/0027-source-schemes.md), [m9-spike.md](m9-spike.md) and [m9-spike-2.md](m9-spike-2.md), and `AGENTS.md`.
2. **Check what moved since 2026-12-03:** the roadmap's `0.3.0` row, issues #470 and #555 to #557, and whether M15 Derived topics or M5b and M10 changed the bus in ways decisions 9 to 11 rely on. Anything that contradicts a decision goes to the maintainer before work starts.
3. **Start L1 and A2 in parallel.** L1 is library work on `main`; A2 needs only the app's folder, so it can start before A1 with a stub engine.
4. **Then by the table's "Depends on" column,** one PR per row, each working from the row, the decisions it cites, the files and the tests. Maintainer rows go to the maintainer.
5. **The app pins `0.3.0-next.N`** while it's built, through the web apps' one `isoloop` catalog (decision 67), and moves to `0.3.0` with the site at the release, since the examples match the live docs.
6. **Before `editor-v0.1.0`:** A9's figures from bench machine 1 only, the prose check on the site copy, a local preview of the site for the maintainer, and the tag on the maintainer's word.

### Decisions after L1 and A2 (2026-12-07, grilled; maintainer, yes to all)

From an independent review of the first source-schemes implementation (isoloop#604) and of A2's first draft, then grilled with the maintainer (Q1–Q12, then Q13–Q16 after a second review).

36. **Which `src` is a URL** (Q1): [ADR 0027](../adr/0027-source-schemes.md) point 12, amended 2026-12-07. The five URL schemes match case-insensitively, `<scheme>://` is a URL, a registered name wins, names are lowercase only, and any other scheme without `//` throws `invalid_manifest` at `spawn`. No codemod. The amendment merges before #604.
37. **Site impact for #604** (Q2) is tracked by isoloop/web#393 until A10, since the site section needs L3 and A9's figures.
38. **The guide for source schemes** (Q3) is L4's page, covering schemes and `mf:`.
39. **NDJSON only** (Q4): `editor-v0.1.0` parses NDJSON, and a line that isn't JSON is an `invalid_json` error. Decision 2 and "Done when" say so. Plain-text log lines (logfmt or a pattern) are in "Later".
40. **Filters compare strictly** (Q5). Numbers compare by value as doubles, so `500`, `500.0` and `5e2` are equal. The query box (A4) reads a bare number as a number, `true`, `false` and `null` as themselves, and a quoted literal as a string.
41. **An empty count is as in SQL** (Q6). With no `groupBy`, a count over no records is `{"count":0}`, there from the first parse step. An empty `groupBy` gives no lines; `checkPlan` refuses `groupBy: []` (decision 51).
42. **Groups come out in first-appearance order** (Q7), and the contract says so. The order is append-only during a parse, and a chunked engine keeps the lowest line per group. Sorting belongs in the viewer or a later sort stage.
43. **`reparsedBytes`** (Q8): after `open(input, from)`, the engine reports in progress how many bytes it read again below `checkpoint.offset`. A2 defines the field, A3 fills it, A9 reads it. Decision 50 refines this.
44. **Only the app is versioned** (Q9). The editor's internal packages go in changesets' `ignore` list, and the app is tagged `editor-v*`.
45. **A checkpoint never goes backwards** (Q10) after a resume, and progress continues from it. The suite tests two crashes in a row. Decision 50 refines this.
46. **Output values are source text** (Q11). Map-stage values and group keys are written as the text of the input line, so every engine gives the same bytes. Fixtures cover floats, exponents and integers above 2^53. Group keys follow decision 48.
47. **A non-scalar group key is `null`** (Q12). An object or array at a `groupBy` field groups as `null`, and stats count such records. Decision 51 refines this.
48. **Group identity is by value** (Q13, refines decision 46), using decision 40's rules: numbers as doubles, strings after unescaping. A group's output key is the source text of its first record, and the null group outputs the literal `null`. Map-stage values stay as source text.
49. **A record is defined by the JSON grammar, not `JSON.parse`** (Q14). A lone-surrogate escape is valid. An out-of-range number is valid, groups as ±Infinity and matches no filter, since a plan can't carry Infinity (refined by decision 65). The last duplicate key wins. Source text is taken after UTF-8 decoding. The suite has a fixture for each, decided before A3 starts.
50. **Resume and totals** (Q15, refines decisions 43 and 45). After `open(input, from)`, page totals may be below `progress.lines` until the parse is done. The checkpoint stays at `from` while the engine reads again. `reparsedBytes` depends on the engine, is bounded `0 <= reparsedBytes <= from.offset`, and resets on each `open`, so A9 sums it across crashes. A rebuild inside `open` never blocks pages.
51. **Non-scalar group keys** (Q16, refines decisions 41 and 47). Parse stats and the checkpoint carry no counter of them, so they stay independent of the plan. A missing value, an explicit `null`, an object and an array all group as `null`, while the filter `x=null` matches only an explicit `null`. `checkPlan` refuses `groupBy: []`.

### Decisions after L2 and L3 (2026-12-07, grilled; maintainer, yes to all)

From an independent review of `@isoloop/federation` (isoloop#608) and the source in the feed (L2, #607), then grilled with the maintainer (Q17–Q23). Q17 to Q22 are in [ADR 0027](../adr/0027-source-schemes.md) point 13.

52. **The ESM check** (Q17): the loader imports the entry and checks for `init` and `get`, and refuses a non-ESM entry before the federation runtime uses it. A `var` entry runs on import before the refusal.
53. **A shared module is `{ version, import }`** (Q18), with the version written by the app, such as `import { version } from 'preact/package.json'`. Subpaths may carry their own versions (decision 59).
54. **A version mismatch warns** (Q18): when the share scope holds another version of a module the loader provides, the loader warns and names both.
55. **At an equal version the loader's copy wins** (Q21, Q22), by the `loaded-first` strategy, which the conformance suite guards on runtime bumps. The loader registers its modules as singletons; there is no `singleton` option (corrected by decision 64).
56. **The unprovided-module warning is information** (Q20), not dev-only: it fires in every build, once per module per worker, and a `warn` option redirects or silences it. Amended 2026-12-25: once per module per loader ([ADR 0027](../adr/0027-source-schemes.md), point 15).
57. **`SourceScheme.detail(rest)`** (Q19): an optional hook that runs on the page (`@experimental`). The feed falls back to `rest` without it, and `mfSource` supplies the remote's entry URL.
58. **The editor's worker loader provides Preact** (Q23): A1's loader provides `preact`, `preact/hooks` and `preact/jsx-runtime`, not React, and the shell depends on `preact` in step with the editor remote.

### Decisions after the second review (2026-12-07, grilled; maintainer, yes to all)

After an independent review of the earlier items, grilled with the maintainer (Q27–Q31, then Q32–Q37 after further reviews). Q27 to Q30 are in [ADR 0027](../adr/0027-source-schemes.md) point 14. Q24 to Q26 were answered first and refined by Q27 to Q29: Q24 (two copies are documented, with no code change) is refined by decision 60; Q25 (`isolateOrigins` adds `worker-src`) is decision 61; Q26 (the TSDoc gives no version numbers) is refined by decision 59.

59. **A subpath gets the version the remote's bundler records** (Q27, then Q32 and Q37; refines decision 53): Vite records the package root's version; Rsbuild records the subpath's own `package.json` version when it has one, and the root's when it has none; a `version` set in the remote's share config overrides it. Tests pin both readings and both overrides (isoloop#617), including a subpath `package.json` with no version (preact 11's shape).
60. **A remote that shares the module as a singleton uses the loader's copy** (Q28, then Q34 and Q36) when the loader's version is equal to or newer than the remote's own bundled copy; otherwise it keeps its own and the worker holds two. For a remote that doesn't share the module as a singleton: with the loader's version equal to the remote's, both Vite and Rsbuild take the loader's copy; within the remote's range, Rsbuild takes the loader's copy and Vite keeps its own; above the range, both keep their own (Q36, measured with fixtures built as `singleton: false` against `^1.0.0`; #617 pins each case). The `requiredVersion` range alone isn't the trigger, and a test covers a loader above the range. A1: the shell and the editor remote use one exact `preact` version, and A1's smoke spec asserts that no `mf:` warning is printed.
61. **`isolateOrigins` covers `worker-src`** (Q29): in `@isoloop/vite`, with a Firefox E2E (PR #614, which closes #470). The E2E (Q33) sends the CSP on every response in that harness mode, so worker scripts get the policy, and a Firefox-only control test expects the import to fail under `worker-src 'self'`, so the test proves #470.
62. **Scheme names match `/^[a-z][a-z0-9-]*$/`** (Q30), a letter first, or `createKernel` throws `invalid_config`. It's unreleased, so no codemod.
63. **Literals in the query box and the contract** (Q31): the query box refuses a bare value that starts with `'` or contains `,`, with the message "quote it", and the contract's `checkPlan` refuses a non-finite `eq`.
64. **Singletons have no effect on remotes** (Q34; corrects decision 55). Registering the loader's modules as singletons changes nothing for a remote, since the remote's own share config decides.
65. **Out-of-range numbers** (Q35; refines decision 49): an out-of-range number is valid, groups as ±Infinity and matches no filter, since a plan can't carry Infinity. web#396 adds a `1e999` record that must share `1e400`'s group.

### Decisions after A1 (2026-12-08, grilled; maintainer, yes to all)

From the review of the app's skeleton (isoloop/web#397, A1).

66. **Vite's preload helper in an isolate** (Q51): `@isoloop/vite` builds `?isolate` modules as chunks of the app build, so Vite inserts its preload helper, and when a dynamic import has dependencies the helper calls `document.querySelector("meta[property=csp-nonce]")`. The worker's `document` stand-in (`packages/dom/src/worker/dom.ts`) throws `NotSupportedError` for any selector that isn't a type selector. It affects a lazy `import()` whose chunk has imports or CSS of its own, in an isolate built inside a Vite app; headless isolates (no `document`) are unchecked; library builds are unaffected. The federation guide's Preact loader example (`import: () => import('preact')` and its subpaths) is one case. [#634](https://github.com/isoloop/isoloop/issues/634) asks for a reproduction in a browser test first, headless included, then a fix in `@isoloop/vite`, with the guide's example running in that test. It's library row L5. A1 uses static imports meanwhile.
67. **One catalog for the pin** (Q53; refines the note after the task table and "Next steps" item 5): web apps take their Isoloop versions from one catalog, `isoloop`, in the workspace file. The earlier wording, "on a branch", was stale since the branch model changed.
68. **`?editor=main` and `?engine=main` are switches inside the Isoloop build** (Q54), with the kernel as the bus. The two native builds have no kernel: their parts call the `Engine` contract directly, over `postMessage` in native + worker. Row A7c1 says so, and A7b builds the two native builds. `?engine=main` stays and answers pages through `kernel.respond` (decision 70).
69. **Keys and retention in decision 10's table** (Q56): `query` and `parse.checkpoint` are compacted under one fixed key, `'current'` (`CURRENT` in `editor-contracts`). `parse.progress` and `parse.stats` are keyless with `last-n: 1`, since the bus guide says a compacted topic keeps keyless records forever.

### Decisions after A1, second round (2026-12-09, grilled; maintainer, yes to all)

From the planning review of `kernel.respond`, the `parse.stats` cap and a respawn fault found in A1 (isoloop#648).

70. **`kernel.respond`** (Q52, Q66 to Q81, Q85, Q87, Q88, Q92): the kernel gains `kernel.respond(topic, handler)`, `@experimental` and additive, so the host can answer a requestable topic. It is row L6, decided in ADR 0030, which is written in its own PR before L6's code. ADR 0030 holds the details: the handler's shape, one host responder per topic, the reply on the responder's own bus connection with no new message, `no_responder` counting host responders, `off()`, bus restarts, and handlers that run at once. This closes the point decision 68 left open.
71. **`EditorBus.respond`** (Q76): A3 gives `EditorBus` a mode-neutral `respond(topic, handler)`, shaped like `kernel.respond` and built on `ctx.bus` subscribe and reply in the isolate build. A3 doesn't wait for L6. A7a wires `?engine=main` to `kernel.respond` once L6 is on a `0.3.0-next.N`, registering it before the editor isolate starts. Until then `?engine=main` can't answer pages, as the shell's README says.
72. **The `parse.stats` cap** (Q64, Q65; isoloop/web#407): `byLevel`, `byService` and `fields` each keep at most 256 keys: the first distinct ones in the file, and within a line in the order the keys are written. A key longer than 64 UTF-16 code units is never kept and takes no slot. A count for a key that isn't kept goes to `other.byLevel`, `other.byService` or `other.fields`. The same rule holds inside `parse.checkpoint`. Which keys are kept depends only on the file, so a resumed parse keeps the same ones. Worst case by the bus's size count: 3 × 256 × (2 × 64 + 4 + 8) = 107,520 bytes, under the 256 KiB record limit. The contract change is its own PR under A2, reviewed by the maintainer before A3 starts, and the summary panel (A5b) shows the `other` counts.
73. **`parse.stats` keeps `last-n: 1`** (Q58, Q77): a `useTopic` reader that falls behind gets gaps once its 1,000-record credit runs out. The `useTopic` figure counts deliveries, and A9's write-up reports the gaps next to it.
    Note (2026-12-14, decision 99): the figure the page shows counts the values the editor's reader hands it, not deliveries. A9 takes records and messages from the kernel's inspection feed.
74. **Same-id respawn** (Q86, Q90, Q91): an isolate stopped and spawned again at once under the same id can lose its bus connection when this happens before the bus has loaded its contracts (isoloop#648). A1 keeps stable isolate ids and runs without React's StrictMode. L7 reproduces the fault first, then fixes it in the bus server. After L7 merges, its bus server test runs against `release/0.2`; the fix is cherry-picked there, in its own PR, only if the test fails, and the result is noted on isoloop#648. A1b turns StrictMode on once A1 is merged and L7 is on a `0.3.0-next.N`. The steward reviews A1b and the maintainer reads its README change.
75. **Touches, and M14 Big-file split** (Q81, Q89): L6 touches `packages/host` and `packages/protocol`, both additive. L5, L7 and decision 76's fixes are fixes, so they need no entry. [M11 Pure kernel core](m11-pure-kernel-core.md) and [M14 Big-file split](m14-big-file-split.md) cut their branches after L6. No app row holds M14's branch: "the M9 editor" in [ADR 0029](../adr/0029-delivery-workflow.md#11-work-already-started) decision 11 means this plan's library rows, as its note of 2026-12-09 says.
76. **Two bus-restart faults found in review** (Q84, Q93), both read from the code and not yet reproduced. An isolate's reply re-sent after a bus restart may answer another request on a memory topic (isoloop#662, `packages/runtime`). On a persistent topic, a request delivered again after a restart may have its answer refused (isoloop#663, `packages/bus`). Each gets a test that reproduces it first and its own fix on `main`, apart from L6. L6's persistent-topic test waits for the second fix if that fault is real. *Note (2026-12-24):* both were real. Each was reproduced and fixed on 2026-12-09 (isoloop#669 for the first, isoloop#668 for the second).

### Decisions on A3 (2026-12-09)

From the review of the TypeScript engine (isoloop/web#411, A3).

77. **A `file.opened` id is fresh per open.** Every open publishes a new `id`, so two tabs never share an output file. Output is stored at `editor/output/<id>.ndjson`, and the engine resumes by id (decision 27). A6 removes the output files of tabs that have closed or crashed.
78. **A stopped parse is a code on `parse.progress`** (amended 2026-12-11 and 2026-12-12). Decision 30's message reaches the editor as an optional field, `blocked`, which is `'open_elsewhere' | 'no_space' | 'failed'`; `no_space` and `failed` are the names decision 84's refusals use. There is no new topic. A file open in another tab publishes `open_elsewhere`, and the offer to read a copy stays as decision 30 says. A full quota publishes `no_space`, and any other error that stops the parse publishes `failed`, so no stop is silent ([isoloop/web#423](https://github.com/isoloop/web/issues/423)). The `Engine` contract gains one line: an engine that runs out of storage throws `QuotaExceededError`. Tests: a unit test for each code; an E2E, where the browser lets a test fill the quota, that shows the message and still pages the input.

    The refused call isn't retried, with one exception ([isoloop/web#424](https://github.com/isoloop/web/issues/424), item 5). A restarted engine may find its own output file still held by the worker that was killed. A test that kills the engine mid-write and restarts it is written first. If it passes, it stays and nothing else changes. If it fails, the first open of the output file after a start waits for the handle, as "keep for later" does (up to about 5 s), before it reports `open_elsewhere`. A stopped parse stays stopped until the file is opened again. A query that arrives while the parse is stopped, or while the slice that fails is still running, doesn't restart it: the engine holds it and the next open applies it, the newest one when several came. A checkpoint that arrives after the stop doesn't open the file again; one that arrives before it, ahead of the parse, does (decision 83), and that parse stops with its own code. An engine that restarts drops the code, gets the file, the query and the checkpoint back from the bus and parses again (decision 27).

    (amended 2026-12-19) The mid-write test passed, but a crash during a block left the file held ([isoloop/web#462](https://github.com/isoloop/web/issues/462)). Each output store's first open waits up to about 5 s; later opens fail at once. A hold that ends within the wait isn't reported.

    *Amended 2026-12-24:* `failed` is also what the engine publishes when its output is lost after the parse has finished. This happens only with the engine on the main thread, when the writer worker (decision 80) is lost. If an output page is waiting on the worker at that moment, `failed` goes out at once; otherwise it goes out when an output page is next asked for, or when a new plan arrives. The editor shows the same message as for a stopped parse; there is no new code and no new page text. Input pages still load, and opening the file again starts a new writer. One loss isn't noticed: a worker that ends with no `error` event where the browser gives the page no Web Locks, or before the worker holds its lock. Its calls then go unanswered and the engine waits ([isoloop/web#450](https://github.com/isoloop/web/issues/450), fixed in [isoloop/web#486](https://github.com/isoloop/web/pull/486)).

    *Amended 2026-12-25:* after a stop, an aggregate (`| count`, `| count by`) that hadn't read the whole file shows no lines, since its counts cover only part of the file. Each progress record says when the plan it names has an aggregate (`aggregate: true`), so the editor works this out from the records, also when the stop comes before the first slice of the next plan or of a restarted engine. A plain query's lines stay. So does a count that had read the whole file, unless a restarted engine was counting it again at the stop. ([isoloop/web#508](https://github.com/isoloop/web/issues/508), fixed in [isoloop/web#510](https://github.com/isoloop/web/pull/510).)

    *Amended 2026-12-25:* an engine in a worker that fails for good, after its fourth crash in a row, stays down until a reload (decision 97) and can't send a code, so the shell does. It repeats the last progress record that named a file, with a fourth code, `engine_down`, in place of any other: on the bus in the Isoloop build, in the page's store in native + worker. A count that hadn't read the whole file then shows no lines, as after any other stop, and the editor has no message for the code, since the status bar says why the engine stopped. Two cases differ, because an engine that is down answers no page request (decision 79): a count whose first lines loaded just before the crash can stay if no record had named it yet, and a count that finished just before the crash goes if the editor first hears that it's whole from the shell's record ([isoloop/web#526](https://github.com/isoloop/web/issues/526), fixed in [isoloop/web#530](https://github.com/isoloop/web/pull/530)).
79. **Over the memory cap, pages carry a reason code.** Above decision 28's cap, `Page` and the `results.page` reply carry an optional `unavailable: 'over_memory_cap'`. It's a code so that other reasons can be added. An aggregate over the cap gets the same code.

    *Amended 2026-12-25:* a second code, `incomplete_aggregate`, is on the output pages of an aggregate the parse stopped partway through, once one of its slices has gone through. An aggregate already over the cap keeps `over_memory_cap`. The code tells the editor what the progress records can't (decision 78): a count no record had named yet, where the lines of the query before it go too, and a count with no lines so far. The editor then shows the heading "Lines not shown", with no message of its own ([isoloop/web#508](https://github.com/isoloop/web/issues/508)).
80. **Every build writes output the same way** (amended 2026-12-11). The main thread has no sync access handle, so on the main thread (the plain native build and `?engine=main`) the engine sends its output to a small writer worker, which uses the same store and the same sync access handle as the other builds. Locking (decision 30) and pages during a parse (decision 11) stay the same in every build. The native build is no longer all on the main thread: it gains one worker and an extra hop for each write and each output page, and its diagram and main-thread CPU figure change. The write-up says so. Where OPFS is missing, output stays in memory under decision 28's cap, as in the other builds.
81. **`parse.errors` is at-least-once** (amended 2026-12-12). A restarted engine can report some errors again (decision 27). The error list keeps one entry per line, so a repeat doesn't show twice. This holds for the errors the engine publishes, each file's first 100 (decision 91).
82. **The E2E hook goes in A7c3.** A3's test builds put the kernel and topics on `globalThis.editorE2E`. A7c3 removes it once the page can open files and crash parts, and the specs use the page's controls.
83. **The engine reads `parse.checkpoint` with a watch before it opens a file.** On the main thread each subscription has its own connection, so the checkpoint can arrive after the file. The engine waits for the watch's first view, under the subscribe grant it already has, so its first publish isn't below the checkpoint on the bus (decision 45). If no view has come 1 s after a file arrives, because the watch is refused or its code is slow or fails to load, the engine logs a warning and opens the file anyway. Until a view comes it publishes no checkpoint short of the file's end, so the checkpoint on the bus doesn't go back (decision 45). A view or checkpoint that arrives later, ahead of the parse, opens the file again from it. The cost stays on that path: progress and stats start from where the engine opened the file, and an engine that restarts before a view resumes from the checkpoint already on the bus, or from the start when there is none, and reports the errors since then again (decision 81).

### Decisions on A6 (2026-12-10)

From the review of opening files (A6).

84. **"Keep for later" is a request the engine answers.** The shell asks with `kernel.request` on `file.keep` (`{ id }`), and the engine copies the open file into OPFS in its worker (decision 9) and answers through `EditorBus.respond` (decision 71) with `{ path }`, or with `{ refused }` and a code: `no_space` (decision 29's check, made next to the copy, or the quota running out during it), `no_opfs` (decision 28), `not_open` (the id isn't the file the engine has open) or `failed` (the copy failed for any other reason, such as a file name the browser's storage refuses or a file that can't be opened for writing; amended 2026-12-10). The engine catches the error, logs it, removes what it wrote and answers, so the shell hears at once: a handler that throws sends no reply, and the caller would wait out its timeout ([ADR 0030](../adr/0030-kernel-respond.md), decision 4). It's a code so that other reasons can be added. The kept file is stored as `kept-<id>-<name>`, so a reload lists it by the name it was opened with; a name the storage refuses, for its characters or its length, isn't changed to fit, and the keep answers `failed`. No refusal is remembered, so asking again tries again. The copy goes in 1 MB pieces with a turn for the bus between them, so pages are still answered (decision 26). A request can arrive twice, so the same id gets the same answer and one copy. The kept file lives under `editor/`, so "clear stored files" removes it (decision 29). Nothing is republished on `file.opened`, and the parse goes on from the `File`. After a reload the shell opens a kept file with a fresh id and its `path` (decision 77). With `?engine=main` the action stays hidden, after A7a too: the main thread has no sync access handle, and its writer worker takes only the output (decision 80). The `Engine` contract doesn't change.

### Decisions on A5a (2026-12-10)

From the review of the input viewer (isoloop/web#418, A5a).

85. **`parse.progress` names the file it counts.** Each progress record carries the `id` of the open file, the one published on `file.opened` (decision 77). The record the engine publishes when it starts, before any file, has no id. The viewer keeps its pages and its length while the id stays the same, which covers an engine that restarts and resumes (decision 27). When the id changes it drops its pages and takes the new count, an empty file's 0 included. A record with no id changes nothing in the viewer. The engine's bus wiring adds the id, so the `Engine` contract doesn't change. The editor reads no new topic and gets no new grant: `file.opened` carries the `File`, and only the engine reads it (decisions 9 and 10).

86. **Past the height cap, the viewer's scroll range follows the file's bytes.** The scrolled content stops at 8 million pixels, under the engines' cap on an element's height, so past about 400,000 lines a scroll offset can't be a line's own offset. Scaling the offset by the line count moved the view while a parse added lines, and correcting the scroll position from an isolate moved the page. The range is tied to the file's size instead, which is known when the file opens and doesn't change:
    - each `parse.progress` record carries `size`, the open file's size in bytes, next to its `id` (decision 85). The engine's bus wiring adds it, so the `Engine` contract doesn't change. The record an engine publishes when it starts has none;
    - a scroll offset is a place in the file's bytes: the top is byte 0 and the end of the range is the last byte;
    - the viewer turns that place into a line from the `bytes` and `lines` of the progress records it has seen for the file, in a straight line between two neighbours. A pair is only added ahead of the last one, so the line an offset shows doesn't change once that part is parsed;
    - the content's height is set once, from the first record that counts lines, and never changes: the file's size at that record's bytes per line, 20 px a line, and at least one viewport plus one pixel for every 30 bytes of the file, up to the cap. A line is at least one byte, so under the cap a pixel of scroll never passes more than the 30 lines a screen shows, however the line lengths are spread, and the end of the range shows the last screen. A first record that covers the whole file gives its lines' own height (amended 2026-12-10);
    - offsets past the parse show empty rows until the parse reaches them;
    - the viewer never moves the scroll position. Home, End, the wheel and the scrollbar are the page's own, the same on the main thread and in an isolate.

    `results.page` doesn't change: pages are asked by line (decision 11). The cost: the scrollbar follows bytes, not lines. Where lines are much longer than elsewhere the same scroll distance passes fewer of them, and where they are much shorter it passes more, up to a screen of lines a pixel. A file whose lines average more than 600 bytes gets more than 20 px a line and scrolls slower in proportion (2 KB lines: about 68 px each), and a file of a few very long lines gets a range longer than its rows need. Past about 240 MB the cap allows less than a pixel for every 30 bytes, so a stretch of very short lines can pass more than a screen a pixel. A viewer that starts after part of the file is parsed spreads that part evenly. The output viewer's range is decision 88.
87. **A newly opened file starts at its top.** When the id on `parse.progress` changes, the viewer drops its pages (decision 85) and shows the new file from its first line. It renders a new scrolling element for the new id, since an isolate can't set a scroll offset.

### Decisions on A5b, A7 and the engine (2026-12-11)

From the planning of the output viewer (A5b) and from isoloop/web#423 and isoloop/web#424, found while testing A6. Decisions 78 and 80 are amended the same day. Each is its own fix PR in `isoloop/web`, apart from A5b and A7.

88. **The output viewer's scroll range is half lines, half bytes.** The output's size isn't known while it's made, so decision 86 can't be used as it is:
    - up to 200,000 output lines the range is the output's own height, 20 px a line, growing as lines arrive, as a list does; that is the first half of the 8 million px range;
    - if the output grows past that, the second half follows the input bytes that the rest of the output is made from, as decision 86 does for the input, from the `outputBytes` and `outputLines` of the progress records. A pair is only added ahead of the last one, so offsets in the first half never change meaning, and an engine that restarts and rebuilds its output leaves the view where it was;
    - each `parse.progress` record carries `outputLines`, the current plan's output line count, and `outputBytes`, the input bytes that output is made from so far. Both start again at 0 with a new plan. `ParseProgress` in the `Engine` contract gains `outputBytes`, with a case in the conformance suite; the engine's bus wiring sets `outputLines`;
    - each plan the query box publishes on `query` carries a fresh `planId`, and the engine's bus wiring copies it onto each progress record, so the viewer ignores a late record of the old plan. No record carried a plan's identity before;
    - a new query starts the output at its top in a new scrolling element, as a new file does (decision 87).

    The cost: in the second half, sparse stretches of output scroll slowly and dense ones quickly. The range grows with the output up to 200,000 lines, then is set once to its full 8 million px when the second half appears, and never changes after. When more than about 120 MB of input is left after output line 200,000, the second half has less than a pixel for every 30 bytes, so a stretch of very short lines can pass more than a screen a pixel (decision 86's limit, at half the range).

### Decisions on A5b and A4b (2026-12-12)

From a review of the output viewer (isoloop/web#433). Decision 10's `parse.errors` row and rows A4, A5b and A7b follow, and the query box's input becomes row A4b, which publishes a query once typing pauses (decision 90).

89. **`parse.errors` names the file it comes from.** Each `parse.errors.v1` record carries an optional `id`, the open file's id from `file.opened` (decision 77). The engine's bus wiring sets it, as it sets the `id` and `size` on `parse.progress` (decisions 85 and 86), so the `Engine` contract doesn't change. The error list reads `parse.errors` from `earliest` and keeps only the entries for the current file, the one named by `parse.progress`, so a restarted editor fills the list again. The topic keeps the last 1,000 errors, and a file publishes at most its first 100 (decision 91), so a restarted editor gets the open file's again. When the parse is done and the list holds fewer of the file's first 100 lines with errors than the summary counts, the page says so, rather than "No errors" or "The first 100".

90. **The query waits for a pause in typing** (amended 2026-12-12). A valid query is published once typing pauses briefly, not on every keystroke, since each plan restarts the output at its top (decision 88). A4b chooses the delay and records it here. A4b set the delay to 400 ms (`PUBLISH_AFTER_MS`, isoloop/web#440): a chosen value, not a measured one, and only the publish waits, so the inline error and decision 15's typing figure don't include it.

91. **`parse.errors` carries each file's first 100 lines with errors.** The engine's bus wiring publishes an error only while the file's error count, from the stats the checkpoint carries, is at most 100, so the limit holds across a restart. `parse.stats` still counts every line with an error. The record's shape and the `Engine` contract don't change. A file with errors on every line no longer pushes its own first errors out of the topic, which keeps 1,000. The native builds pass the same 100 (A7b).

### Decisions on A7 (2026-12-13, grilled; maintainer, yes to all)

From the planning of the three builds (row A7; Q5, Q8, Q11, Q12).

92. **A7 is three tasks** (Q11): A7a, the main-thread engine's pages and the writer worker; A7b, the two native builds; A7c, block and crash, `?read=`, the metrics strip and the end of the E2E hook. They land in that order, and A8 and A9 follow A7c. Decision 97 splits A7c into A7c1, A7c2 and A7c3, and A8 and A9 follow A7c2 (2026-12-13).

93. **Crash where nothing supervises a part** (Q5). Where the kernel doesn't supervise a part, the app does what careful code does:
    - native + worker: the page keeps the last checkpoint it received, terminates the worker, starts a new one and resumes from that checkpoint;
    - plain native and `?engine=main`: an engine crash is an exception on the main thread, so the parse stops with `failed` (decision 78) and nothing restarts it;
    - the editor, in the native builds and under `?editor=main` in the Isoloop build, gets an error boundary around its mount, as the dashboards' native builds have;
    - the write-up reports restart time and bytes parsed again for the builds that restart, and "no restart" for plain native.

94. **The metrics strip** (Q8) is a small strip in the shell, following the dashboards' strip, with the same code on the main thread in every build. It shows the frame rate and the longest frame gap, input latency, and, from the parse's progress (`parse.progress` in the Isoloop build), the parse's elapsed time, its bytes, and the bytes parsed again after a restart. Every figure exists in all three builds, so it needs no new topic. Its labels are copy; the maintainer approved them on 2026-12-13 (decision 97), and new strings go to the maintainer.

95. **Block goes over a topic of the app's own** (Q12). The shell publishes `part.block` (`part.block.v1` in `editor-contracts`), a memory topic naming the part to block, and the engine and the editor read it from `latest` and block for decision 12's 3 s. Each remote gets a subscribe grant for it (decision 10). It's app code only, with no change to the library. Crash uses `kernel.inspect().kill(...)`, which is `@experimental` (see [Open risks](#open-risks)); the shell's README says so.

### Decisions on A7b (2026-12-13; maintainer)

From the review of A7b, the two native builds (isoloop/web#447).

96. **What the native builds show and carry.**
    - **Build links** (in A7c2): the status bar's "Build:" label becomes three links, one to each build, so the builds link to each other as in the plant dashboard's build switch.
      Note (2026-12-14, decision 99): two links and the current build's name as plain text, with no parameters carried over.
      *Amended 2026-12-15:* see decision 100.
    - **Bus code** (kept, disclosed in A9): the native builds load the same `./Editor` and `./Engine` remotes (decision 8). These carry `@isoloop/bus` code, for the topic definitions in `editor-contracts` that the remotes' bus wiring uses. A native page downloads and evaluates it, and never publishes or reads a topic. The native shells carry no Isoloop code, and A7b checks their built files for it. A9's write-up says what each native page loads and never uses, with its measured size.
    - **Generate and keep** (Isoloop build only): the native builds have no "Generate logs" and no "Keep for later", since both need the kernel (decisions 5 and 84). A9 reports the generator's writes and the keep copy for the Isoloop build only and says why, as decision 93 does with "no restart".

### Decisions on A7c (2026-12-13; maintainer)

From the planning of row A7c (Q1 to Q8).

97. **A7c is three tasks.** This amends decision 92. A7c1 is block and crash in every build, with the shell's README line on `kill`. A7c2 is `?read=`, the metrics strip and the build links. A7c3 is the end of the E2E hook. A7c1 lands first, then A7c2, then A7c3 (amended 2026-12-14, decision 99; before, A7c2 and A7c3 followed in either order). A8 and A9 follow A7c2.
    - **Native + worker restarts** (refines decision 93): the crash control, a worker error and a failed load take one path. The page starts a new worker after 250 ms, 500 ms, then 1,000 ms. The fourth crash in a row stops the engine with a message. A crash after the worker ran 60 s or more counts as the first again. This is the kernel's default rule.
    - **Cases with no control** (refines decision 82): the generator killed mid-write, the note for a list that is missing errors, and a refused query publish have no control on the page. Their E2E cases go with the hook, and their unit tests stay.
      Note (2026-12-14, decision 99): two more cases go the same way, and the engine spec checks what the page shows.
    - **Restart limit:** the Isoloop build keeps the kernel's default supervisor numbers. The fourth crash in a row fails a part, and a crash after the part ran 60 s or more counts as the first again. The page shows its stop message. The editor's surface keeps the kernel's fallback, and its Retry starts the editor again. The engine stays down until a reload.
    - **Copy:** the maintainer approved this set on 2026-12-13:
        - Controls: group labels "Engine" and "Editor", each group with "Block for 3 s" and "Crash".
        - Block titles: "Keep the engine busy for 3 s" and "Keep the editor busy for 3 s".
        - Crash titles:
            - Isoloop isolate: "End the engine's worker, as a crash would. Isoloop restarts it." (and "the editor's")
            - Native + worker: "End the engine's worker. The page starts a new one from the last checkpoint."
            - Main-thread engine: "Throw an error in the engine, on the main thread. Nothing restarts it."
            - Main-thread editor: "Throw an error while rendering. An error boundary catches it."
        - Boundary: "The editor crashed: {message}", then "Reload the page to start it again."
        - Status: "The engine stopped: {why}", "The editor stopped: {why}" and "Engine restarts: {n}".
        - Strip (`aria-label` "Measurements"):
            - "Frame rate": "{n} fps"
            - "Longest frame gap": "{n} ms", with the tooltip "The longest gap between two frames in the last 10 s"
            - "Input latency": "{n} ms" or "no input yet", with the tooltip "Median time from an input to the next frame, over the last 10 s"
            - "Parse time": "{s} s" or "—", with the tooltip "From the file's first progress record to its end, on the page's clock"
            - "Parsed": "{x} of {y} MiB"
            - "Parsed again": "{x} MiB" or "—"
            - "Stats read with: useWatch" or "useTopic", on the isolate editor only
        - Build names: "Isoloop", "Native", "Native + worker".
        - README: "The crash control ends a part's worker with `kernel.inspect().kill(id)`. `kernel.inspect()` is `@experimental` and may change before it's stable."
        - Any other string still goes to the maintainer.

### Decisions on A7c1 (2026-12-14; maintainer)

From the review of A7c1, block and crash in every build (isoloop/web#449).

98. **A7c1's strings and status bar** (2026-12-14). This adds to decision 97's copy list, and refines its last line and decision 94's: only strings a page shows go to the maintainer. The maintainer approved:
    - **The crash control's stop reason:** "the crash control ended its worker" follows "The engine stopped: " or "The editor stopped: " when the crash control caused the part's last crash: for either part in the Isoloop build, and for the engine in native + worker. In the Isoloop build any other crash keeps the kernel's message.
    - **Native + worker's other reasons:** "its worker failed: {message}" for a worker error with a message, and "its worker failed" without one. An engine remote that doesn't load keeps the message it had: "its worker could not load the engine remote: {message}".
    - **The editor's boundary**, when the crash control throws: "the crash control threw while rendering".
    - **"Engine restarts: {n}"** shows from the first restart and counts for the page's life. A restart counts when the new part starts: each `isolate:ready` after the first in the Isoloop build, each worker's `started` after the first in native + worker.
    - **After a main-thread engine's crash,** its Block and Crash stay enabled.
    - **A main-thread engine that crashes before any file is open** says "The engine threw an error before a file was open. Open a file to start a parse."
    - **The control groups' labels** show with a colon, "Engine:" and "Editor:", as the status bar's labels do. The group's accessible name has none.
    - **Apostrophes:** A7c1's new page strings use ’. The older strings that use a straight ' are left for a separate change.
    - **Strings no page shows,** such as a message only the console gets, need no approval. Review checks them as code.
    - **README prose** that describes how the code behaves is reviewed as code, not by the maintainer, unless the row's review cell gives the README, or the whole row, to the maintainer, as row A1b's does for its README. Page strings a README quotes still need the maintainer's approval.

### Decisions on A7c2, A7c3 and A8 (2026-12-14; maintainer)

From the planning of rows A7c2, A7c3 and A8 (Q1 to Q16).

99. **A7c2's count, formats and links; what A7c3 drops; A8's diagrams.** This amends decisions 73, 96 and 97 and adds to the copy lists of decisions 97 and 98.
    - **The `?read=` count** (amends decision 73): `useTopic` gives a component the newest value only, so records that arrive between two renders reach it once, and a second subscription on the topic would replace the hook's. The isolate editor counts the `parse.stats` values its reader hands it, with either reader, and its summary panel shows "Stats updates shown: {n}". Both readers start from the value the topic retains (`useTopic` reads from `earliest`), and that value counts. The count needs no new topic. With `useTopic` it can be lower than the records the isolate received, and is never higher. A9 takes the records and messages for both readers from the kernel's inspection feed (`bus:metrics`, `@experimental`) and reports them next to the count and the gaps.
    - **The count is per file:** it starts again at 0 when the newest progress names another file id, as "Parsed" and "Parse time" do. `parse.stats` carries no file id, so at a file change a value or two can fall on either side. A restarted editor starts at 0.
    - **The count shows** whenever the isolate editor does, 0 included.
    - **Number formats:** whole numbers for fps and ms; one decimal for seconds and MiB, as in "12.4 s", "37.5 of 200.0 MiB" and "3.0 MiB"; whole KiB, rounded up, as the file list shows sizes. The count uses the summary panel's thousands separators.
    - **"Parsed"** shows "{x} of {y} KiB" for a file under 1 MiB, and "—" until a file is open.
    - **"Parsed again"** shows "{x} KiB" under 1 MiB.
    - **Input latency** is the median, as its tooltip says.
    - **Raw values:** the strip and the count also carry their raw values on `data-` attributes, for the specs and A9's runner. No page shows them (decision 98).
    - **Build links** (amends decision 96): "Build:" is followed by "Isoloop", "Native" and "Native + worker". The current build is plain text marked `aria-current="page"`, and the other two are links, as in the plant dashboard's build switch. Each link is relative, to the other build's folder, and carries none of the current address's parameters, since the native builds read none.
      *Amended 2026-12-15:* see decision 100.
    - **Tab titles** use the same names: "Large-file editor", "Large-file editor (Native)" and "Large-file editor (Native + worker)".
    - **Order** (amends decision 97): A7c1, then A7c2, then A7c3. A7c3's specs read "Parsed again" from the strip, which A7c2 adds. A8 and A9 follow A7c2.
    - **Files in the specs:** a spec makes a big file in the page and drops it on the page, in every build. A file of 50 MB or less can go through the file input.
    - **More cases with no control** (adds to decision 97's three): "reports no error twice when the engine crashes just after reporting one" and "never moves the checkpoint back after two crashes in a row" need a crash at a moment a click can't hit. Their E2E cases go with the hook. The first keeps its unit test, and A7c3 adds a unit test for two crashes in a row. Every other crash in the specs uses the page's Crash control.
    - **What the engine spec checks:** what the page shows: the share parsed, the summary's counts, the error list's lines and "Engine restarts: {n}". The page shows no checkpoint, and its error list merges entries, so checkpoint order and "no error twice" stay in the unit tests.
    - **Another tab holds the output file:** the spec sets the next file's id from the test's side, before the page opens the file, and keeps both tabs. The built page isn't changed for it.
    - **The start-up sequence** (refines decision 18 and row A8): one sequence diagram in `apps/editor/architecture/` of the default Isoloop build, from page load to the first progress record, with a note on what `?engine=main` changes. It links to the library's `mf-load` diagram for the scheme and doesn't repeat it. Row A8's "source-scheme sequence" is this diagram.
    - **Three build diagrams:** Isoloop with both parts in isolates, its generator isolate and the bus worker; Native, with its writer worker (decision 80); Native + worker. The Isoloop diagram says in notes what `?editor=main` and `?engine=main` move. Those two layouts aren't drawn, and their counts aren't tested.
    - **The drift test** (decision 20) is a unit test. It checks each build diagram's thread and pool counts against a table of the workers each build starts, which the shell's own start-up code reads. Citations follow `main` and are checked by anchor, as the library's `docs/diagrams` are, with the anchor tool copied into the app.
    - **Published in A10:** A8 commits each diagram's JSON and rendered page, externalised as the plant dashboard's are. Publishing them and any link from the page go with A10's copy.
      *Amended 2026-12-24:* A10 publishes them through the site's diagram build, as the library's are, so they carry the same policy tag. The plant dashboard's stay as they are, copied with no policy ([isoloop/web ADR 0002](https://github.com/isoloop/web/blob/main/docs/adr/0002-site-build.md#amended-an-apps-diagrams-2026-12-24), isoloop/web#499).
    - **Copy:** the maintainer approved on 2026-12-14: "Stats updates shown: {n}"; "{x} of {y} KiB" and "—" for "Parsed"; "{x} KiB" for "Parsed again"; and the two tab titles above.

### Decisions on the restyle (2026-12-15; maintainer)

100. **Restyle** (web#463): the editor takes the plant and markets dashboards' toolbar, layout and colours.
    - **Build links** (amends decisions 96 and 99): the header's "Build" switch names the three builds, the current one as text marked `aria-current="page"` and the other two as links, as in the plant dashboard. The status bar shows the current build's name only. The links' addresses don't change.
    - **Dark only** (amends decision 14): the editor uses the plant and markets dashboards' layout and colours, under `ui`'s fixed-dark bar, and has no light theme.
    - **Header labels**: "Build", with "Builds" as the switch's accessible name, as on the dashboards. The "Layout" switch's labels are "Layout", "Side by side" and "Stacked". "Engine:" and "Editor:" keep their colons (decision 98).
    - **Devtools switch**: the Isoloop build's bar carries the dashboards' Devtools switch. The native builds don't.
    - **Layout** (refines decisions 1 and 3): the query box sits above both viewers. Input and output are side by side over 1100 px and stacked at 1100 px and under, with a "Layout" switch in the header, "Side by side" and "Stacked", where both fit. The choice isn't kept across reloads or build links. The file controls are one compact row above the editor.
    - **File controls**: a switch shows one view at a time, "Open" (the file picker and the stored files) or "Generate" (the generator; on the native builds, the note that generating needs the Isoloop build). The switch's accessible name is "Open or generate". Open shows first, after a reload too, and generating doesn't switch views. A file can be dropped on the controls in either view, and the line naming the open file shows in both. The native note reads "Generating logs needs the Isoloop build. Files stored there are listed under Open."

### Decisions on shared copies (2026-12-25; maintainer)

101. **Load order decides which copy a later remote uses** (isoloop#777; amends decision 60). Decision 60's rule holds for the first remote loaded in a worker; for a later one, a copy that's already loaded can win, and a worker doesn't always hold two. The texts and the loader's version messages are corrected, and which copy a remote uses doesn't change ([ADR 0027](../adr/0027-source-schemes.md), point 15).

## Later

Where the editor's next stages land. Each is a new `editor-v*` tag after its milestone's release. Only the first row and M15's slot are decided; the rest are proposals each milestone's grilling confirms or changes.

| Release | Milestone | What the editor gains |
| --- | --- | --- |
| After `0.2.0` | [M13 Benchmark gate](m13-benchmark-gate.md) | Once the editor exists, the 60 MB parse, typing and scrolling during a parse as gate scenarios, with an `editor-v0.1.0` baseline. Decided in M13's grilling |
| `0.3.0` | M9 (this plan), with [ADR 0027](../adr/0027-source-schemes.md) | `editor-v0.1.0`: the shell, the editor, the TypeScript engine on `mf:`, the three builds, watchers on progress and stats |
| `0.3.0` | [M5b](m5b-delivery-batching.md), [M10 Bus pacing](m10-bus-pacing.md), M8 Watchers W2 | Fewer messages for bursts of `parse.progress`; one watch per engine pool, waking from a snapshot. All three are on `main` (W2, the last, delivered 2026-12-17), so the first tag is built with them |
| `0.4.0` | [M5 Shared-memory engine](m5-shared-memory-engine.md), M8 Watchers W3 | A Rust/WASM engine remote behind the same `Engine` interface, passing the same suite; `parse.stats` in shared slots. Needs COOP and COEP headers, which GitHub Pages can't send, so it runs in dev and on the bench, and the live site keeps the TypeScript engine |
| `0.4.0` | [M15 Derived topics](m15-derived-topics.md) | The query box's plan becomes a derived topic, kept by a derive isolate; the TypeScript and Rust derive engines compared on the editor's files at 1 to 200 MB |
| `0.5.0` | [M12 Tauri](m12-tauri.md) | A desktop build reading files from disk, with no OPFS copy, compared with the file hand-off cost from `editor-v0.1.0` |
| `0.6.0`–`0.8.0` | [M6 adapters](m6-adapters.md) | Optional: an editor remote rebuilt in Vue, Svelte or Solid, swapped in through Module Federation |
| `1.x` or `2.0` | [M16 Native runtimes](m16-native-runtimes.md) | The engine run natively in the Tauri shell, compared with WASM and TypeScript on the same files |
| `2.0.0` | [Node, Bun and server-side rendering](roadmap.md#towards-20-node-bun-and-server-side-rendering) | The same engine on a server, parsing a file with no page |
| Floating: first minor from `0.6.0` to `1.0.0` after WebMCP ships without a flag | [M7 WebMCP to stable](m7-webmcp-stable.md) | The engine's queries as agent tools |
| Not scheduled | A second engine for plain-text log lines | Logfmt or a pattern per line, to JSON. `editor-v0.1.0` parses NDJSON only (decision 39) |

## Open risks

- **The bus isn't for bulk data.** It carries a `File` as a handle on memory topics only; persistent topics reject it with `not_encodable`. Output and kept files depend on OPFS, with the in-memory caps of decision 28 where it's missing.
- **An aggregate's output can't be appended to OPFS,** so a high-cardinality `count by` (by timestamp, say) on 200 MB lives in memory. Over the 60 MiB in-memory cap, its pages carry decision 79's `over_memory_cap`.
- **`shared` singletons don't reach across workers.** A shared React is downloaded once but held once per isolate; the write-up shows the memory figure.
- **An isolate entry targets the render bridge.** The editor's `./Editor.isolate` goes through the Preact adapter; a component written for the DOM directly doesn't run in a worker unchanged.
- **The runtime's worker support is recent.** Rsbuild's `var` entry already fails in workers; the example pins its versions.
- **The showcase rests on `@experimental` APIs:** watchers, `kernel.watch`, `kernel.respond`, `kernel.inspect().kill(...)` for crash (decision 95), the inspection feed's figures in A9's write-up (decision 99), and the hook and `@isoloop/federation` once they ship. The page and the shell's README say so.
- **A virtualised viewer is real work.** Scrolling a 200 MB file smoothly, in pages fetched by `request`, is the biggest build item; the task list sizes it after the spike.
- **No policy on GitHub Pages,** for the editor's pages or their workers, and no shared memory there either. Shared memory needs headers, and so does a policy that reaches the workers; the pages carry no meta CSP (decision 14). The write-up says so plainly (row A9), and so does the site's Editor tab (row A10).
