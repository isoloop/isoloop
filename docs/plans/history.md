# History

What was decided and shipped, by date, newest first. The order ahead is in the [roadmap](roadmap.md), and each milestone's status in the [plans index](README.md#milestones). Until 2026-11-25 this was one paragraph in the plans index; it was split into dates with its wording kept.

## 2027-01-02

- [M11 Pure kernel core](m11-pure-kernel-core.md) is done: it merged into `main` with a merge commit (#881), after its release round. The public API is unchanged, and so is behaviour, apart from two edge cases around a bus restart. The benchmark gate: it passes on the branch's head, 2e32b793, against the `0.2.0` baseline, and no figure fails when compared with `main` by the same rules. What the whole split costs: in the host bench, `kernel.publish` while no bus runs handles 19 to 23% fewer calls per second, and the 50 ms check with 100 isolates makes 5 to 6% fewer passes per second. No other figure shows a clear difference.

## 2026-12-31

- [M11 Pure kernel core](m11-pure-kernel-core.md): all tasks are done on its milestone branch, and the release round is left. What `kernel.ts` and `bus/controller.ts` decide is in seven pure modules, with tests that run in Node. Bus recovery and the wake queue are step functions. Since the branch was cut, `kernel.ts` went from 1,637 lines to 480 and `controller.ts` from 917 to 342, leaving out blank lines and comments. Each host page is 6,063 to 6,072 B larger, under the ceiling of 6,656 B. Waking many isolates and queueing thousands of messages while no bus runs got slower, and a few other calls by a few per cent ([what got slower](m11-pure-kernel-core.md#what-got-slower)). Task 6b, added on 2026-12-30, took back part of the first.

## 2026-12-30

Merged on isoloop/web's `main` since the entry of 2026-12-28, and shown on `next.isoloop.dev` with `next-v0.3.0-8` unless noted:

- [M9 Large-file editor](m9-large-file-editor.md): once the engine is down for good, the editor's top line says that it stopped (isoloop/web#553), and the editor has its message also when no file was open before (isoloop/web#566, closing isoloop/web#546; decision 78 amended in isoloop/isoloop#866). The status bar says when the bus is down for good (isoloop/web#568); the viewers' part of isoloop/web#547 is left. The summary's counts keep their list markup in an isolate (isoloop/web#565, closing isoloop/web#494). The four architecture diagrams are rendered again (isoloop/web#576). Filed: isoloop/web#582 (the viewers say "No file yet" for a file opened after the engine stopped).
- **Markets and plant:** chart labels and values no longer overlap a title or get cut off (isoloop/web#554, #564 and #569), and the site's Markets screenshot is retaken (isoloop/web#574). The header switches show a whole focus ring (isoloop/web#573, closing isoloop/web#495). On the interactive pages each widget has its full height before it first draws (isoloop/web#578, part of isoloop/web#521, which stays open). Filed: isoloop/web#583 (changing a filter while the markets page starts drops the filters from the URL).
- **On `isoloop.dev`:** `markets-v0.9.4`, from `release/0.2`, has the fix of isoloop/web#554 (isoloop/web#561). The label fixes of isoloop/web#564 and #569 are on `main` only.
- **Tests and CI:** fixes for tests that passed only on a retry or timed out (isoloop/web#570, #571, #575, #577, #579 and #580); isoloop/web#281, #459 and #496 stay open. Both repos tightened the review workflow's permissions.
- **Waiting:** isoloop/web#491, #493, #497, #511 and #536 need the site on a library preview newer than `0.3.0-next.5`. isoloop/web#555 needs one that has [M11 Pure kernel core](m11-pure-kernel-core.md).

## 2026-12-28

- [M11 Pure kernel core](m11-pure-kernel-core.md) has started. The tasks on `main` (0a to 0e) are merged, `milestone/m11-pure-kernel-core` is cut, and the tests before the split (1a to 1c) are its first tasks. Of the 22 faulty edits those tests are for, five already fail a test that came with the fixes, so 17 are left.
- [M9 Large-file editor](m9-large-file-editor.md): decision 78 is amended for what the editor shows after an engine crash. A finished count whose final lines never came says "Lines not shown" (isoloop/web#544, closing isoloop/web#520). Once the engine is down for good, the editor says "The engine stopped. Reload the page to start it again." (isoloop/web#545, closing isoloop/web#533). A plain query keeps its loaded lines when the engine crashes as it finishes, and "The engine isn’t answering; lines will show when it does." shows only while lines in view are missing (isoloop/web#550, closing isoloop/web#551). Three limits are filed in isoloop/web: #546 (no message in the editor when the engine goes down before any file was open), #547 (the viewers still promise lines after the bus is down for good) and #548 (old and new lines of a file rewritten on disk can mix in Firefox). Of row A10b, the workflow part is merged (isoloop/web#549): `release.yml` accepts `editor-v*` tags, and so does the `github-pages` environment there. The version, the tag, the README link and the post are left.

## 2026-12-27

- [M11 Pure kernel core](m11-pure-kernel-core.md) is planned, and its outline is now a full plan. Bus recovery and the wake queue become step functions, and the other decisions in `kernel.ts` and `bus/controller.ts` become plain functions in pure modules. Each host page may grow by at most 6,656 B. It needs no decision record. The fixes in the code to be split, the API check and new tests come before the split, which happens on `milestone/m11-pure-kernel-core`. M17 Sandboxed isolates waits for it, so the roadmap's diagram has an arrow between them.
- [M9 Large-file editor](m9-large-file-editor.md): A10a, the site pages and the READMEs, is merged (isoloop/web#540, isoloop/isoloop#798): the Editor tab on `/examples/`, the editor's diagrams at `/examples/editor/architecture/`, the Module Federation section on `/features/`, the "many teams" sentence, and the README lines in both repos. Two fixes to the app came with it: after a crash of the bus worker the page and a running engine publish again what the new bus lost (isoloop/web#538), and an editor that restarts shows the query its output follows (isoloop/web#541). Decisions 10, 12 and 27 are amended to match. A10b (the workflow's `editor-v*`, the tag and the post) is left.
- [M9 Large-file editor](m9-large-file-editor.md): row A10 is two rows (decision 34). A10a (the Editor tab, the features section, the "many teams" sentence, the diagrams and the READMEs) lands on isoloop/web's `main` and shows on `next.isoloop.dev`. A10b (the tag and the post) stays after `0.3.0`, since app tags go on `release/0.N`.

## 2026-12-26

- [M9 Large-file editor](m9-large-file-editor.md): A9b, the bench run and write-up, is done (isoloop/web#537). The [write-up](https://github.com/isoloop/web/blob/main/apps/editor/shell/comparison/results/README.md) measures the three builds on bench machine 1, at isoloop/web `3612937`. A10 (site, README and tag) is left.
- [M14 Big-file split](m14-big-file-split.md) is done: it merged into `main` as one PR (#791), with [ADR 0032](../adr/0032-size-and-complexity-limits.md) accepted.
- [M9 Large-file editor](m9-large-file-editor.md): the plan follows how A9 was measured. A9 is two rows: A9a, the comparison's runner (isoloop/web#534, and a timing fix in isoloop/web#535), and A9b, the bench run and write-up (decision 34). Decided 2026-12-25: `parse.stats` goes out at most about 10 times a second, not thousands, so the write-up's reason for the watchers no longer rests on messages saved (decisions 10 and 19); the main-thread write has no figure, and CPU and memory are read in Chromium only (decision 15); a build for the comparison only opens the inspection feed, and the runner counts the messages itself (decisions 82 and 99).
- [M9 Large-file editor](m9-large-file-editor.md): decision 15 also says which figures are measured at 60 and 200 MiB only, that typed text, page reads and the first output row have two times, with painted in the main tables, where page reads have a 95th percentile, which hand-off figures there are, what counts as a late frame, and that five rounds don't balance the order of three builds. Decision 96 names Zod beside the bus code in the native pages, and decision 99 says when a round of the two readers is left out. The maintainer agreed to these points the same day, with the sizes left to a trial on bench machine 1; the order of the builds is a note on how the run was made.
- [M14 Big-file split](m14-big-file-split.md) is planned and starts. It sets limits on file length, function length, complexity and nesting depth ([ADR 0032](../adr/0032-size-and-complexity-limits.md), proposed), which replaces ADR 0021's "no line cap". It's one branch and one PR, an exception to ADR 0029's milestone branch and task PRs. [M11 Pure kernel core](m11-pure-kernel-core.md) now comes after it, not alongside, and also takes the host's bus controller and its long test file.

## 2026-12-25

- [M9 Large-file editor](m9-large-file-editor.md): decisions 78 and 79 are amended after web#510 (closing web#508): after a stop, an aggregate that hadn't read the whole file shows no lines, under the heading "Lines not shown". Progress records carry `aggregate: true`, and output pages a second code, `incomplete_aggregate`. Two follow-ups are filed in isoloop/web: #520 (a finished count can leave an empty row) and #526 (a count in view stays partial when the engine stops for good).
- [M9 Large-file editor](m9-large-file-editor.md): decision 78 is amended again after web#530 (closing web#526): once an engine in a worker is down for good, the shell repeats the last progress record that named a file with a fourth code, `engine_down`, and a count that hadn't read the whole file shows no lines. Decision 10's `parse.progress` row names the code and the shell as its publisher. Row A10 says that the site's Editor tab covers web#517 (what a bus crash loses), if it's still open then.

## 2026-12-24

- [M9 Large-file editor](m9-large-file-editor.md): on GitHub Pages the editor's three build pages carry no meta CSP, like the other example apps, so on the live site the pages and their workers run with no policy. A9's write-up says so, names the policy the measured runs were served under and links the hosting guide (decision 14, row A9).
- [M9 Large-file editor](m9-large-file-editor.md): decision 78 is amended after web#486 (closing web#450): with the engine on the main thread, a writer worker lost after the parse has finished publishes `failed`, at once if an output page is waiting on it, otherwise when an output page is next asked for or a new plan arrives. The editor shows the stopped parse's message; there is no new `blocked` code and no new page text. A worker that ends with no `error` event isn't noticed where the browser gives the page no Web Locks, or before the worker holds its lock. One follow-up is filed in isoloop/web: #503 (a count query that runs into a lost writer leaves `{"count":0}` as output line 1).
- [M9 Large-file editor](m9-large-file-editor.md): decision 99 is amended after web#499: A10 publishes the editor's architecture diagrams through the site's diagram build, with the same policy tag as the library's. The plant dashboard's stay as they are, copied with no policy.

## 2026-12-23

- The order after `0.3.0` revised on 2026-12-09 ([below](#2026-12-09)) is now in the [roadmap](roadmap.md#releases), the plans, the rule targets and [ADR 0022](../adr/0022-tauri.md). The roadmap's `0.3.0` row gains the dates M5b Delivery batching and M10 Bus pacing were done, and its patch line reads `0.2.x`, from `release/0.2`. Decided the same day: if M17 Sandboxed isolates moves to `0.5.0`, M12 Tauri stays in `0.5.0`, after it.

## 2026-12-19

- [M9 Large-file editor](m9-large-file-editor.md): decision 78 is amended after web#476 (closing web#462): the mid-write test passed, but a crash during a block left the output file held, so each output store's first open now waits up to about 5 s and later opens fail at once; a hold that ends within the wait isn't reported. Four follow-ups are filed in isoloop/web: #478 (nothing shows during the wait), #479 (a held first open delays other writer calls under `?engine=main`), #480 (`writer.ts` reuses `isOpenElsewhere`) and #481 (a deterministic end-to-end repro for a kill with an open in flight).

## 2026-12-17

- [M8 Watchers](m8-watchers.md) W2 is delivered; it ships with `0.3.0`. Task 13 measured markets on bench machine 1 before and after W2 (isoloop/web#468): with the price tables on one watch per pool worker, half as many values cross to the watchers, and Chromium and Firefox post 65 to 110 fewer messages a second, with no CPU or memory cost beyond the spread; the burst-rule fix on its own takes the price tables from about 15 to about 105 views a second on Chromium, for about 10 percentage points more main-thread CPU.
- Task 13's results were grilled (Q1–Q7), answered by an independent review's recommendations under the maintainer's approval to finish W2 that way. W2 gets no page-paint settle, and the cost of pacing on the worker's frames is followed up in #732; WebKit's low view rate is #733 and doesn't hold W2; watchers against subscriptions were measured again after W2 as task 13b ([isoloop/web#470](https://github.com/isoloop/web/pull/470), merged the same day): about equal under `own`, fewer messages with a watcher under `teams`. The plan's *Done-when check (W1)* has a dated note, and its done-when is unchanged.

## 2026-12-16

- Filed while finishing [M8 Watchers](m8-watchers.md) W2, outside its scope: #726 (run the clean-merge test on PRs into `main`) and #730 (the devtools value preview's size in characters).
- [M8 Watchers](m8-watchers.md) W2's tasks 1 to 11 are done: a pool worker watches through one bus connection of its own, with frozen values and a 100 ms deadline per member (#629 the last part); a woken isolate's snapshot no longer reads the whole log; the host loads its watch code on the first `kernel.watch`. In the wake bench (#725), with 100 keys and 1,000 records published while asleep, a wake reads 1,100 records whether the log holds 1k, 10k or 100k, and the first wake after a bus restart reads 2,000 to 101,000. The guide and TSDoc for freezing, the deadline, waking and a visual isolate's frame rate are #728. Task 13, markets on bench machine 1, is next; the plan's *Done-when check (W2)* lists each item and the PR that meets it.
- [M8 Watchers](m8-watchers.md) W2's burst rule was grilled (Q1–Q6, yes to all), after task 10 (#629) found a burst stuck at about 10 views a second: once a burst's second view came one commit interval or more after its first, every later view waited one interval for its `seen`, and on a port that only watches that happened every time. A view that arrives within one frame (16 ms) of the previous view's `seen` going out is now a burst too, and 16 ms joins the fixed constants; point 39's "about 10 views a second" becomes one view per settled `onView`. A visual isolate's `useWatch` keeps pacing on its worker's frames. Written up as ADR 0023's 2026-12-16 amendment (task 1b), accepted the same day (#718); the fix and a pacing test bound by the worker's frames follow in one PR on `main` before task 10 (task 6b), closing #601. Task 13's "before" is the commit before W2's first code PR, with and without the fix.
- [M8 Watchers](m8-watchers.md) W2's freezing was grilled in two rounds, while building task 10 (#629): the freeze walk skipped a `Map` or `Set` whole, and ADR 0023's point 40 said `ArrayBuffer`, `Map`, `Set` and `Date` could be frozen as objects, which the code never did. The walk now goes into a `Map`'s keys and values and a `Set`'s members; only plain objects and arrays are frozen, so the `Map` or `Set` itself, `ArrayBuffer`, `Date`, `RegExp`, `Error` and any other object stay a documented gap. The extra cost for values that hold a `Map` or `Set` is stated in words, with no bench run. Written up as ADR 0023's second 2026-12-16 amendment (task 1c), accepted the same day (#721); the fix follows in its own PR on `main` before task 10 (task 7b).
- [M8 Watchers](m8-watchers.md) W2's rule-event dates were grilled (Q1–Q3, yes to all), since task 10 (#629) may merge days after its verification. Each `built` event, and each `amended` event on a released rule, carries the UTC day the code that makes it true merged on `main`; the day of the decision stays in the event's `why`. A PR verified earlier gets one last commit on merge day that changes only those dates, checked narrowly instead of verified again, which needs an amendment to ADR 0029. The date rule is written in the plan's notes under the *Amended by task* table, not in an ADR.
- [ADR 0029](../adr/0029-delivery-workflow.md)'s decision 7 was grilled (Q1–Q4) for the date-only commit the rule-event dates need, since [M8 Watchers](m8-watchers.md) W2's task 10 (#629) may merge days after its verification. On a code PR into `main`, a clean merge of `main` keeps the verification once every check is green again, with the risk written down (Q2); a date-only commit gets a narrow check instead of a new verification, and the two stack in any order, one check walking the branch's own commits on the head being merged (Q1); the maintainer's word given at one head covers a later head reached only through those commits, with a PR comment naming the heads, for the review of a PR only (Q4). Task PRs into a milestone branch and backports keep the current rule; the milestone case is decided before the first task PR that adds rule events merges into a milestone branch (Q3). The four questions were answered by an independent review's recommendations, under the maintainer's approval to finish M8 Watchers W2 that way, and written up as ADR 0029's 2026-12-16 amendment (#724).

## 2026-12-15

- [M9 Large-file editor](m9-large-file-editor.md): the editor takes the plant and markets dashboards' toolbar, layout and colours (web#463): the header's "Build" switch holds the build links and the status bar shows the current build's name only; dark only; the header labels "Build" and "Builds" approved, with "Engine:" and "Editor:" keeping their colons; the Isoloop build's bar carries the Devtools switch; the query box sits above both viewers, which are side by side over 1100 px and stacked at 1100 px and under, with a "Layout" switch in the header, and the file controls are one compact row that shows the Open or the Generate view, picked with a switch (decision 100).

## 2026-12-14

- [M9 Large-file editor](m9-large-file-editor.md): in planning of A7c2, A7c3 and A8, the isolate editor counts the `parse.stats` values its reader shows, per file and from 0, and A9 takes records and messages from the inspection feed; the strip's number formats, KiB under 1 MiB, the build links with the current build as text, and the tab titles; A7c3 follows A7c2, drops two more E2E cases with no control and adds a unit test for two crashes in a row; A8 draws one start-up sequence and three build diagrams, with a drift test on worker counts (decision 99).
- [M9 Large-file editor](m9-large-file-editor.md): in review of A7c1, the maintainer approved its stop reasons, the editor boundary's message and when "Engine restarts" counts; a main-thread engine's Block and Crash stay enabled after a crash, and a crash before any file is open has its own message; the control groups' labels end with a colon; new page strings use ’; strings no page shows and README prose about how the code behaves are reviewed as code (decision 98).

## 2026-12-13

- [M9 Large-file editor](m9-large-file-editor.md): A7c is three rows: A7c1, block and crash in every build; A7c2, `?read=`, the metrics strip and the build links; A7c3, the end of the E2E hook. Native + worker restarts its worker with the kernel's default numbers, then stops with a message. The Isoloop build keeps the kernel's default restart limit. Three behaviours with no control on the page lose their E2E cases with the hook and keep their unit tests (decision 97).
- [M9 Large-file editor](m9-large-file-editor.md): in review of A7b, the three builds link to each other from the status bar (in A7c); the native builds keep the shared remotes' bus code, which A9 discloses with its size; "Generate logs" and "Keep for later" stay in the Isoloop build only, and A9 says why (decision 96).
- [M9 Large-file editor](m9-large-file-editor.md): A7 is three rows: A7a, the main-thread engine's pages and the writer worker; A7b, the two native builds; A7c, block and crash, `?read=`, the metrics strip and the end of the E2E hook (decision 92). Where the kernel doesn't supervise a part, a crashed engine worker restarts from the last checkpoint, a main-thread engine crash stops the parse with `failed`, and a main-thread editor sits behind an error boundary (decision 93). A small metrics strip in the shell shows the same figures in every build (decision 94). Block goes over a new app topic, `part.block`, and crash uses the `@experimental` `kernel.inspect().kill(...)` (decision 95).

## 2026-12-12

- [M9 Large-file editor](m9-large-file-editor.md): `parse.errors` records name the file they come from, and the error list keeps only the open file's (decision 89); the query box's input is a new row, A4b, before the three builds (A7), and publishes a query once typing pauses (decision 90).
- [M9 Large-file editor](m9-large-file-editor.md): a stopped parse stays stopped, and a query that comes during the stop is held for the next open (decision 78).
- [M9 Large-file editor](m9-large-file-editor.md): the engine publishes each file's first 100 errors, and the summary counts all (decision 91).
- [M9 Large-file editor](m9-large-file-editor.md): the query box publishes 400 ms after the last keystroke, a chosen value (decision 90).

## 2026-12-11

- [M9 Large-file editor](m9-large-file-editor.md): the output viewer's scroll range is half lines, half bytes (decision 88); every build writes output through the same store, by a writer worker on the main thread (decision 80); a parse stopped by storage or any other error shows a code (decision 78).

## 2026-12-09

- The order after `0.3.0` was revised, first agreed by the maintainer on 2026-12-06 and confirmed on 2026-12-09 ([roadmap](roadmap.md#releases)). A new milestone, [M17 Sandboxed isolates](m17-sandboxed-isolates.md), an opt-in tier that runs code you don't trust, planned as an opaque-origin sandboxed frame, joins `0.4.0` with M5, M8 Watchers W3 and M15; if it isn't ready, it moves to `0.5.0` ahead of M12. [M12 Tauri](m12-tauri.md) moves to `0.5.0`, when M5's verdict is known, so it reuses M5's Rust segment code or writes its own. The adapters ship one per minor: M6a Vue in `0.6.0`, M6c Svelte in `0.7.0`, M6d Solid in `0.8.0` with Solid 1 and Solid 2 (2.0.0 went stable on 2026-11-17), and M6b DOM group 2 with Vue if its spike needs it, otherwise with Svelte. [M7 WebMCP to stable](m7-webmcp-stable.md) loses its slot and ships in the first minor from `0.6.0` to `1.0.0` after WebMCP ships without a flag. [M16 Native runtimes](m16-native-runtimes.md) follows M12 and M15. The sandbox changes how workers start and how pools work, so it settles before more adapters build on it, and the adapter conformance suite can then run both tiers. `0.3.0`, `1.0.0`, `2.0.0` and the 1.0 done-when are unchanged. `kernel.respond` ships in `0.3.0` with [M9 Large-file editor](m9-large-file-editor.md), row L6 ([ADR 0030](../adr/0030-kernel-respond.md)). The rules for ADR 0022 now target `0.5.0`, except the two `kernel.respond` rules, and the `derive.*` rules for ADR 0024 target `0.4.0`, where M15 was placed on 2026-11-30. [#657](https://github.com/isoloop/isoloop/issues/657) records that a first-party isolate can reach the bus's OPFS files and its Web Lock; the sandbox tier closes that only for sandboxed isolates.
- [M9 Large-file editor](m9-large-file-editor.md) was grilled again after its skeleton (2026-12-09, yes to all): `kernel.respond` comes into `0.3.0` as row L6 with ADR 0030; the `parse.stats` cap; a same-id respawn fault ([#648](https://github.com/isoloop/isoloop/issues/648)) with rows L7 and A1b; and the plan no longer records who builds a row (decisions 70 to 76).

## 2026-12-08

- [M9 Large-file editor](m9-large-file-editor.md) was grilled after the app's skeleton (A1, isoloop/web#397; Q51, Q53, Q54, Q56 in the plan, yes to all). Vite's preload helper throws in an isolate, because the worker's `document.querySelector` takes only type selectors; [#634](https://github.com/isoloop/isoloop/issues/634) and a new library row L5 cover it (decision 66). Web apps pin `isoloop` through one catalog, and the plan's stale "on a branch" wording is fixed (decision 67). `?editor=main` and `?engine=main` are switches inside the Isoloop build, with the kernel as the bus, while the native builds call the `Engine` contract directly (decision 68, A7). Decision 10's topics get keys and retention: `query` and `parse.checkpoint` compacted under `'current'`, `parse.progress` and `parse.stats` keyless with `last-n: 1` (decision 69). Decisions 66 to 69.

## 2026-12-07

- [ADR 0019](../adr/0019-versioning-and-releases.md) was amended for a new package's first publish (Q41a–i, yes to all). npm's trusted publishing can't create a package, so a new `@isoloop/*` package starts with an empty `0.0.0` placeholder that the maintainer stage-publishes by hand from a throwaway login (a README with an `@next` install line and a link, no code); both versions are deprecated at once; the trust entry is added only once the version PR is merged and the dry run is green, with approval within 48 hours; every real version still comes from `release.yml` with provenance; `latest` stays on the placeholder until the first minor. The first case is `@isoloop/federation` for `0.3.0-next.2`.

- [M9 Large-file editor](m9-large-file-editor.md) was grilled once more after an independent review (Q27–Q31, yes to all). [ADR 0027](../adr/0027-source-schemes.md) gains point 14: scheme names match `/^[a-z][a-z0-9-]*$/`; a shared subpath gets the version the remote's bundler records; a remote that shares the module as a singleton uses the loader's copy when its version is equal to or newer than the remote's own, and otherwise keeps its own; registering the loader's modules as singletons has no effect on remotes, which corrects point 13. `isolateOrigins` in `@isoloop/vite` covers `worker-src` (#614, closes #470); its Firefox E2E sends the CSP on every response in that harness mode, so worker scripts get the policy, and a Firefox-only control test expects the import to fail under `worker-src 'self'`, so it proves #470 (Q33). The query box refuses a bare value starting with `'` or containing `,`, and `checkPlan` refuses a non-finite `eq`. Decisions 59 to 63. Further reviews refined them (Q32–Q37, decisions 64 and 65): Vite records the package root's version; Rsbuild records the subpath's own `package.json` version when it has one, and the root's when it has none; a `version` set in the remote's share config overrides it (Q32, Q37; tests for both readings and both overrides in #617); the loader's copy applies to a singleton remote, and a re-check with `singleton: false` fixtures against `^1.0.0` measured the rest per bundler (Q34, Q36: equal version, both take the loader's copy; within the range, Rsbuild does and Vite keeps its own; above it, both keep their own); singletons have no effect on remotes, split from the name pattern; and an out-of-range number groups as ±Infinity and matches no filter. Q24 to Q26 were answered first and refined by Q27 to Q29: two copies documented with no code change (refined by decision 60), `isolateOrigins` adding `worker-src` (decision 61), and TSDoc without version numbers (refined by decision 59).

- [M9 Large-file editor](m9-large-file-editor.md) was grilled after L2 and L3 (Q17–Q23, yes to all), following a review of `@isoloop/federation` (isoloop#608). [ADR 0027](../adr/0027-source-schemes.md) gains point 13: the loader imports an entry and checks for `init` and `get` before the runtime uses it; shared modules are `{ version, import }` with the app's own version, registered as singletons with `loaded-first`, so at an equal version the loader's copy wins and another version warns; the warning for an unprovided module fires in every build, once per module per worker, with a `warn` option; `SourceScheme` gets an optional `detail(rest)` for the feed. The editor's worker loader provides Preact. Decisions 52 to 58.

- [M9 Large-file editor](m9-large-file-editor.md) was grilled again after L1 and A2 (Q1–Q12, yes to all), following an independent review. [ADR 0027](../adr/0027-source-schemes.md) gains point 12: a `src` loads as a URL for `http`, `https`, `blob`, `data` and `file` (any case) or `<scheme>://`, a registered name wins and is lowercase only, and any other scheme without `//`, such as `mff:x`, throws `invalid_manifest` at `spawn`; no `src` that loaded before stops working, so no codemod. The editor parses NDJSON only in `editor-v0.1.0`; the `Engine` contract gets strict comparison, SQL-style empty counts, first-appearance group order, `reparsedBytes`, source-text output values and `null` for a non-scalar group key; a checkpoint never goes backwards. Decisions 36 to 47. A second review added Q13–Q16 (decisions 48 to 51): group identity by value, records by the JSON grammar rather than `JSON.parse`, resume totals and `reparsedBytes` bounds, and no counter of non-scalar group keys.
- [M8 Watchers](m8-watchers.md) W2 was grilled (Q1–Q24, yes to all), in three rounds, each checked against the code in an independent review before the maintainer answered. A pool worker gets one bus connection of its own for watches, and its members' watches run over it, with a `join` per member carrying a token, a grant check per member, values frozen once when the hub applies them, and a 100 ms deadline so a slow or hidden member doesn't hold back the others. A woken isolate's snapshot comes from the topic's snapshot map, kept while a suspended isolate watched the topic and caught up on every use, so waking no longer reads the whole retained log; a sleeper with `keys` wakes only for them. The host loads its watch code on the first `kernel.watch`, from an `@internal` `@isoloop/protocol/watches` entry. Written up as ADR 0023's 2026-12-07 amendment (points 35 to 48), accepted the same day (#606), with 12 more tasks in the [plan](m8-watchers.md#tasks-w2); the tasks that change `bootstrap.ts`, `kernel.ts` or the loader start after M9 Large-file editor task L1 merges.

## 2026-12-06

- [M10 Bus pacing](m10-bus-pacing.md): the maintainer's hidden-tab check is done. Chrome and Firefox delivered every record within 3 ms of publish and Safari within 52 ms (its hidden tab's isolates published 13 records a second instead of 85, since it slows worker timers), so decision 9's "window off while hidden" isn't needed. The bench stays for later releases (`pnpm hidden-tab`, `pnpm hidden-tab:https` for another machine).
- [M10 Bus pacing](m10-bus-pacing.md) is **done**. The maintainer approved four decisions after a grill that went through two independent reviews: publisher linger is closed, not built (plant's publishers send at most once per 25 to 50 ms, so a 1 to 4 ms window changes about −0.2% of `publish` and `result` messages against a bar of 50%, and halving them would take 110 to 150 ms; `bus.delivery` also doesn't reach isolate bus clients); [ADR 0016](../adr/0016-fewer-messages-per-record.md)'s `bus.no-fire-and-forget-publish` stays; a new rule says a message-count change must move CPU or something users see beyond the spread between rounds; and one deliver per worker for a record several isolates there read is a sized idea for a later milestone (about −240 of plant's 1,690 bus messages a second, to check against the delivery counters). Outside M10: the maintainer's manual hidden-tab check (a small follow-up turns the window off while hidden if timers are clamped) and the site copy in isoloop/web#391, which ships with `0.3.0`. ADR 0028 isn't amended.

## 2026-12-05

- [M10 Bus pacing](m10-bus-pacing.md) task 5 ran on bench machine 1 (five rounds, 1 h 3 min of bench mode) with the driver in `bench/pacing/` (#593): plant at 5 kHz and markets at size normal, `isoloop:matched`, built from one `isoloop/web` commit with `@isoloop/*` `0.2.0` and with M10's libraries. Markets' port messages fell by 48% (2,650 to 1,377 a second), plant's by 3% (2,404 to 2,325), since plant's busiest subscription gets 20 records a second. CPU, typing, late frames, first data and recovery stayed within the spread on every engine. A `publish` and its `result` are 36% of plant's bus port messages, the case for publisher linger (decision 4); per-subscription `pace` and host publish batching stay out. Written up in the [bus pacing investigation](../investigations/bus-pacing.md), for the maintainer's review.
- [M10 Bus pacing](m10-bus-pacing.md) was rewritten from ADR 0028 and grilled (Q1–Q10, yes to all; the first round went through two independent reviews). Batching ships always on, with one `@experimental` setting, `KernelConfig.bus.delivery { windowMs, max }` (1 ms and 64; `windowMs: 0` off); a busy stream's window is about 4 ms, since browsers clamp nested timers, and is documented as such; a delivery counter in the bus metrics, shown in devtools when the setting is set; per-subscription `pace` and publisher linger deferred with triggers; the host's `kernel.publish` stays unbatched; plant and markets measured on bench machine 1 before and after. ADR 0028 was amended the same day (decision 5). M10 doesn't wait for M14 Big-file split.
- [M5b Delivery batching](m5b-delivery-batching.md): prototypes A (publish batching on the client), B (coalescing on the broker, `fixed` or `adaptive`, a `MessageChannel` tick or 1 ms) and A+B were built on `spike/m5b-*` branches, not merged, and run on bench machine 1 (five rounds, three engines, 2 h 26 min of bench mode). A+B with an adaptive 1 ms window delivers at least 228,050 records/s on the gated case and 68,705 with one record per task on every engine, against 26,969 and 26,571 on Firefox for `main`; a single record and click-to-paint stay within the limit. Written up in the [delivery batching investigation](../investigations/delivery-batching.md) and proposed as [ADR 0028](../adr/0028-delivery-batching.md) (no protocol version change, the §9 budget kept); the maintainer accepted it the same day, which finishes M5b.
- [M5b Delivery batching](m5b-delivery-batching.md) was grilled (Q1–Q9, yes to all): two prototypes (client publish batching; adaptive broker coalescing), then both together; a candidate is out if it adds more than 1 ms at the median for a single idle record; Chromium and Firefox decide, WebKit is reported; one block of runs on bench machine 1 on the maintainer's word. Work item 1, the bench matrix (1/10/50/100 subscribers, single record, Zod; not gated), is in `bench/throughput` behind `BENCH_MATRIX=1`.
- [M13 Benchmark gate](m13-benchmark-gate.md) is done: the runner, budgets, compare, post script and docs merged (#575–#579), the `0.2.0` baseline recorded on bench machine 1, and the first real gate run posted "pass, 0.2.0 baseline" on #581. [M5b Delivery batching](m5b-delivery-batching.md) can start.

## 2026-12-04

- [M13 Benchmark gate](m13-benchmark-gate.md) was grilled (Q1–Q17, yes to all, with Q2, Q4, Q12–Q14 and Q17 revised the same day). The gate runs the `bench/` set on bench machine 1 on request, never on its own, since bench mode pauses the server's other containers; the run is started from the dev machine, which posts a `bench-gate` status and comment on the PR with `gh`, so the server still holds no GitHub credentials. A regression against the `0.2.0` baseline fails it (5 rounds, median, more than 10% or twice the spread); the design §9 budgets are shown as met or not met and become floors once a release meets them. No ADR. M5b Delivery batching starts once the runner, budgets and baseline merge, not after the PR posting.
- M13 Benchmark gate, Q18: a gated bench that crashes in any round fails the gate, shown as crashed in round N apart from regressions (decision 16).
- M13 Benchmark gate, Q21: the §9 budgets the `0.2.0` baseline meets on every engine they apply to (idle memory per isolate for vanilla, Preact and React) are marked met and fail the gate from then on; throughput and click-to-paint overhead are not met yet (decision 17).
- M13 Benchmark gate, Q22: a gated metric may set a minimum absolute change below which it never fails, 2 ms for click-to-paint overhead, since WebKit's is 0–1 ms in whole milliseconds (decision 18).
- `@isoloop/*` 0.2.0 released: [M8 Watchers](m8-watchers.md) W1 and the issues labelled `0.2`. `main` moves on to `0.3.0-next.N` previews; `release/0.2` replaces `release/0.1` as the live line.

## 2026-12-03

- The rules registry goes public: the Archeion board ships on isoloop.dev at `/rules/` with `0.2.0`, with a short guide, which reverses [ADR 0026](../adr/0026-rules-registry.md)'s "not published" (amended in #568, noindex in #570). Isoloop moved to Archeion 0.2.0 (`@sabbz/archeion`, #567). `0.2.0-next.2` was published so the site could pin it; isoloop/web#383 added the board to next.isoloop.dev.

## 2026-12-02

- M9 Large-file editor's [task list](m9-large-file-editor.md#tasks): four library tasks for `0.3.0` (source schemes, the feed's `source`, `@isoloop/federation`, its docs) and ten app tasks for `editor-v0.1.0`, starting after `0.2.0`. Grilled 2026-12-03 (Q1–Q4, yes to all): the `Engine` contract stays in the app until M15, the viewer split into A5a and A5b, reviews and who builds each row; a [start guide](m9-large-file-editor.md#starting-the-work) for the conversation that picks it up.
- Source schemes and `@isoloop/federation` were grilled (Q1–Q13, yes to all) and written up as [ADR 0027](../adr/0027-source-schemes.md), accepted the same day. The maintainer moved them to `0.3.0`, and the M9 Large-file editor with them, so the editor uses `mf:` from its first tag and `0.2.0` carries only M8 Watchers W1 and its issues.
- The M9 Large-file editor's second spike ([m9-spike-2.md](m9-spike-2.md)) was grilled (Q1–Q9, yes to all): a dropped `File` goes over a memory topic as a handle, read by the engine directly, with no OPFS copy unless kept for later; parse slices of at most 10 ms; in-memory caps where OPFS is missing; storage checks; a second tab; `jitless` contracts ([plan](m9-large-file-editor.md#from-the-second-spike-2026-12-02-grilled-maintainer-yes-to-all)). Issues #555 (guide), #556 and #557 (`0.3`).
- #552 was grilled (Q1–Q14, yes to all). Plant-bench's slower Firefox recovery after a block on `0.2.0-next.1` starts at 62713d1, #389's lag clock: on Firefox the kernel's check runs late, and the lag clock leaves that time out of the heartbeat kill, so the kill comes 300 ms to 1.1 s later. Playwright's 50 ms poll causes most of the lateness under `one` and `matched`; under `split` the page's own workers cause it without the poll. The 4.4 s rounds (isoloop/web#381) are the same delay, missing one of the stats engine's once-a-second records. It's how the lag clock is meant to work, not a regression, so the library doesn't change in #552 (Q12–Q14). What follows:
  - a separate issue measures a floor per check below which lateness doesn't count, against #389's starvation runs, outside `0.2`;
  - plant-bench stays as it is until its `1.0` generation, which times recovery inside the page;

## 2026-12-01

- The bus's 1,000-call limit was grilled after isoloop/web#366 lost records to `void bus.publish` in a burst (Q1–Q8, yes to all):
  - Q1: keep rejecting with `bus_unavailable` past the limit; no queueing in the library and no ADR.
  - Q2: a section in the bus guide: what the limit is, that a catch-up burst can reach it, and to await a publish whose record you need or keep fewer in flight, with a sample helper.
  - Q3: the section is cherry-picked to `release/0.1` after the docs PR merges on `main`.
  - Q4: `inboxLimit` stays private.
  - Q5: the same rule is written down for `kernel.publish`.
  - Q6: the helper is sample code in the guide, not part of the library.
  - Q7: the message names the actual limit and says what to do; the code stays `bus_unavailable` (patch changeset).
  - Q8: this entry.

## 2026-11-30

- M9 moved from the shop to a large-file editor and was grilled again (Q1–Q20, yes to all), renamed **M9 Large-file editor** ([plan](m9-large-file-editor.md), previously `m9-module-federation.md`). `apps/editor` in `isoloop/web` has a shell and two Module Federation remotes, an editor and a headless engine, parsing and querying NDJSON and logs of 1 to 200 MB. Files and output go through OPFS, not the bus; the bus carries the query, progress and stats (watched), errors, a checkpoint and output pages by `request`. Three builds: native, native with a hand-written worker, and Isoloop. The engine sits behind an `Engine` interface with a conformance suite, so the WASM, Rust and native engines are measured on the same files later ([Later](m9-large-file-editor.md#later)). The first spike's findings (#471) carry over; a second spike (OPFS, sync handles, a `File` in a record, page reads) comes before the task list.
- Decided the same day: [M15 Derived topics](m15-derived-topics.md) ships in `0.4.0`, next to M5.
- The M9 Large-file editor's second spike ran on `0.2.0-next.1` ([m9-spike-2.md](m9-spike-2.md)): OPFS writes and sync-handle reads, a `File` handed over the bus (no copy, delivered in milliseconds; rejected on a persistent topic), a generator writing to OPFS, and page reads by `request` during a parse, on Chromium, Firefox and WebKit. It suggests handing dropped files to the engine as a `File` rather than writing them to OPFS on the main thread, which took 3.1 s for 60 MB on Firefox, and notes that WebKit has no OPFS in an ephemeral session.

## 2026-11-27

- A rules registry was grilled (Q1–Q31, yes to all) and written up as [ADR 0026](../adr/0026-rules-registry.md), accepted the same day: what holds today, one fact per rule, in `docs/rules/`, with each rule's history of decisions and amendments, checked in CI and shown on a local board. It's internal tooling, not a milestone, and runs beside M8 Watchers W1.

## 2026-11-26

- The remaining `0.2` issues were grilled (Q1–Q19, yes to all):
  - #346: a `measuring` state and a `measured` move reason for isolates in quarantine only to be measured, bisect moves included; `quarantined` and `steady` stay for offenders.
  - #409: `supervisor.healthyAfterMs` (default 60 000) is the healthy run that clears the count of short runs, and `withinMs` is the restart window only; ADRs 0001 and 0007 are amended before the code.
  - #410: the React and Preact adapters share one bus subscription per topic across every `useTopic`; the first caller's `from` wins, with a dev warning; M8 Watchers W1's `useWatch` reuses the module.
  - #411: `ctx.bus.publish` and `kernel.publish` become `(topic, value, { key? })`, like `request`, `reply` and `usePublish`, as a hard break in `0.2` with an `isoloop migrate` codemod; the codemod tooling and the `breaking:` changeset check land first ([ADR 0019](../adr/0019-versioning-and-releases.md), decision 10).
  - #389: detectors that tell a starved page from a hung worker are measured first, then the design is grilled and goes into an ADR; nothing from #384 is reused, and its regression becomes a test.
- M9 Module Federation example was grilled (Q1–Q25, then Q26–Q31 on the gaps they left: a read switch for measuring, a strict CSP, where the spike lives and who runs it, the look, the announcement; its decisions, replaced on 2026-11-30 except those [carried over](m9-large-file-editor.md#carried-over-from-the-shop)). It becomes a shop, `apps/shop` in `isoloop/web`: a host and three remotes from three teams (a React product page, a Preact cart, React recommendations built with Rsbuild), each switchable between Module Federation on the main thread and an isolate. It's also the showcase for M8 Watchers, so it now waits for W1. Isolate mode loads remotes through the app's own bootstrap first, then through a `resolveRemote` hook in core and a new `@isoloop/federation` package, whose ADR follows the spike. Only what's new against M3g is measured. The spike starts now on `0.1.x`.
- From the same grilling: an amendment to [ADR 0023](../adr/0023-watchers.md) adds `kernel.watch` to W1, with the shop's header badge as its use case (accepted the same day, #464).
- The M9 spike ran ([write-up](m9-spike.md)): Module Federation remotes load inside Isoloop workers on Chromium, Firefox and WebKit, built with the Vite plugin and with Rsbuild, under a CSP without `'unsafe-eval'`, with React downloaded once in both modes. Rsbuild remotes need an ESM entry; Firefox checks a worker's static imports against `worker-src`, which the hosting guide misses (#470); the `resolveRemote` hook needs a part in the worker.

## 2026-11-25

- The plans index was split in three: the [roadmap](roadmap.md) (releases, the order and what 1.0 and 2.0 need), the [plans index](README.md) (the milestones and conventions) and this history. Finished milestones' rows were cut to their date and tag, and their detail moved here.
- M8 Watchers W0 was grilled (Q1–Q30, yes to all) and [ADR 0023](../adr/0023-watchers.md) accepted; W1 is next.
- Added from a design chat with the maintainer: two outlines, each grilled with its ADR before it gets a task list. M15 Derived topics: topics defined by a plan over other topics (filter, map, window, groupBy, aggregate), each kept by a derive isolate, a headless isolate the kernel owns, so a heavy derivation never runs in the bus worker; a TypeScript engine first, then a Rust/WASM engine on M5's toolchain that ships only if it does better on M13. M16 Native runtimes: runtime as part of placement (`worker`, `wasm`, `native`) in a Tauri app, derive isolates first, on M11's decisions, M12's shell and M5's engine built natively. Neither is in [Releases](roadmap.md#releases) yet: M15's slot is open, and M16 runs isolates outside the browser, which the 2026-11-18 rule leaves to `2.0`, so whether it ships in `1.x` is the first question in its ADR. The suggested order (M15 with the TypeScript engine, then M5 and M12 in `0.4.0`, then M16) is not a release decision.

## 2026-11-24

- Decided in a grilling: the order in [Releases](roadmap.md#releases), which replaces the 2026-11-16 order (M6, M7, then M5 and M5b).
- Seven milestones were added as outlines, each grilled before its task list: M8 (watchers, current-value reads beside streams), M9 (a Module Federation example, which answers the question M3g left open by using the plugin itself), M10 (bus pacing, from a 2026-11-20 bus exploration), M11 (a pure kernel core), M12 (Tauri), and M13 and M14, which give ids to the two notes that were in the plans index (the benchmark gate and the big-file split).

## 2026-11-23

- `0.1.0` shipped, which completed M4. On the way: the docs live with the API reference on `0.1.0-next.10`, the source layout in `0.1.0-next.11`, and the staged release pipeline rehearsed in `0.1.0-next.12`.
- M4d: the staged pipeline (`release.yml`), rehearsed in `0.1.0-next.12`, became the only way to publish, then `0.1.0` went on npm with provenance.
- M4c: the write-up (task 27), [the post](../posts/m4c-docs.md); the skill link (task 26) done (web#285).

## 2026-11-22

- M4a done on `0.1.0-next.12`. Task 14, the real-agent run with the write-up, done. Task 12, the skill, done (isoloop#374), and published in `0.1.0-next.12`, so `npx isoloop skill add` installs it from npm.

## 2026-11-21

- Decided in a grilling: M4e joins M4 before `0.1.0`. It lays out each package's `src/` under ADR 0021, adds the checks that keep it that way, and adds a bundle-size guide. It was built the same day and shipped as `0.1.0-next.11`.
- M4e: grilled (Q1–Q31, yes to all), ADR 0021 accepted (#347), tasks 1–17 built the same day (#349–#366, web#240), with 3b and 5b added. The bundle-size guide went live in `site-v0.7.0`.
- M4c's done-when met (`site-v0.6.0`): `/docs/` live with 14 guides, the API and CLI reference from the published types, `llms.txt` and Markdown copies; the docs pipeline (the `docs` skill, `docs/writing.md`, `docs:check` with the TSDoc check, the steward) in CI. Search (task 25) done the same day.

## 2026-11-20

- M3j ran alongside M4 and shipped as `processor-v0.3.0`: on `0.1.0-next.6`, the File processor lost no file in 26 balancer runs (write-up web#200, published web#201); fixes found by its runs shipped in `0.1.0-next.3` to `next.6`.
- M4d: the API frozen in `0.1.0-next.9`.

## 2026-11-17 to 2026-11-19

- Built on `0.1.0-next.0` to `next.5`: M4a's tool surface, the `isoloop` CLI with its dev MCP, `@isoloop/webmcp` (Chromium, and Firefox since ADR 0018's amendment on 2026-11-19), markets' tools and the cost per call, and all of M4b: the inspection feed (ADR 0020) and the devtools panel, live on plant and markets behind `?devtools=1` (`plant-v0.3.0`, `markets-v0.8.0`).
- M4a: tasks 1–11 and 13 done by 2026-11-19. M4b: tasks 1–11 done by 2026-11-19, ADR 0020 accepted and amended.
- Next: M4c, then M4d's API freeze, M4a's skill and real-agent run, and the release.

## 2026-11-17

- Decided in a grilling: 0.1 gets agent support, so M4 became an initiative of four epics: M4a agents (tools on contracts under ADR 0018, `kernel.request`, the CLI with a dev MCP that is no longer droppable, an `@experimental` `@isoloop/webmcp`, `AGENTS.md` and a skill), M4b devtools, M4c docs (with `llms.txt`) and M4d the release (the API freeze first). M4a was grilled and ADR 0018 accepted.
- M7 is no longer a spike: M4a answers its questions, and it became "WebMCP to stable", in [Towards 1.0](roadmap.md#towards-10), waiting only for WebMCP to ship.
- M3h was built: `@isoloop/balancer` is on `next`, the plant and markets interactive pages place `auto` widgets with it, and the new `apps/processor` example (a Playground and a File processor) is its demo, measured on the bench server against `one` and `own`. plant's interactive page places `auto` widgets since `plant-v0.2.0`, and markets' since `markets-v0.6.0`.
- M3e shipped as `plant-v0.2.0`, after plant was re-measured and written up.
- M3h shipped as `processor-v0.1.0` that day, after its write-up's review (web#133).
- M3i (grilled from M3h's File processor measurement: backlog, packing back and fewer moves, inside the balancer only) was built and measured the same day (web#149); its write-up (web#150) found three gaps in the balancer itself: work after `await` that the busy time misses, no packing back, and files lost in runs where the kernel gave up on processors.
- Next: M3j (grilled from that write-up: a reported busy time, packing and the quarantine fixed, and given-up isolates handled, inside the balancer only), alongside M4a, then the rest of M4 (0.1).

## 2026-11-16

- M3g (a federated native build against Isoloop's React + Preact build) was added, after M3e; when it was grilled the same day it moved to run in parallel with M3e, since it needs nothing M3e builds, and shipped as `markets-v0.5.0` that day.
- M3e was grilled the same day: it became an interactive mode for the two example dashboards, with dashboard topics as its only sources and manual placement, and automatic placement split out as M3h.
- M3h was grilled the same day too: an opt-in, host-side balancer driven by a new per-member `busyMs`, with a quarantine pool for widgets that block; its library half (ADR 0017, `busyMs`, the balancer) can be drafted alongside M3e, merging only after the ADR is accepted.
- Later that day the balancer's demo and measurement moved to a new example, `apps/processor`, since plant's page left it little room.
- Decided in a grilling: M4's devtools are a panel drawn by an isolate, with a dev MCP as its last, droppable item; the Isoloop Builder, an app where a non-technical user asks an agent for a whole page, its sources and topics included, is planned in its own repo, separate from M3e (clarified the same day); after 0.1 the order is M6 (Vue, Svelte and Solid adapters), M7 (WebMCP spike), then M5 and M5b. Existing milestone ids stay, so M6 comes before M5 in the graph.

## 2026-11-15

- M3f (markets parity) shipped as `markets-v0.3.0`, which completed the M3 initiative: the markets dashboard now runs native, native + workers and pooled placements, measured in matched pairs.
- M3e (the live widget creator) moved out of M3 that day and is a standalone epic.

## 2026-11-14

- M3d (the plant dashboard) shipped as `plant-v0.1.0`, which also completed M2d.
- The website launched as `site-v0.1.0` the same day; it lives in `isoloop/web` and is planned there.

## 2026-11-08

- Decided: pools come before 0.1 so the plant dashboard can use them.

## Up to 0.1.0

The milestones that led to `0.1.0`, as the plans index drew them until 2026-11-25:

```mermaid
flowchart LR
  M0 --> M1 --> M2 --> M3a --> M3b --> M4
  M2 --> M2b --> M4
  M2b --> M2c --> M2d --> M3d --> M3f --> M3e --> M3h --> M3i --> M3j --> M4
  M3f --> M3g --> M4
  M3b --> M3c --> M3d
  M3b -. "dashboard metrics reused" .-> M4
```

M1 and M2 overlapped: `packages/bus` is pure TypeScript with no browser dependency, so M2 tasks 1–6 ran in parallel with M1.
