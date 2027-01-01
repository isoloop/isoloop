# Bundle size

What each Isoloop import adds to an app's JavaScript, and the guard that keeps it in check ([ADR 0021](../../docs/adr/0021-source-layout-and-entry-points.md), decisions 6 and 7).

## What it measures

`bundle-size.ts` bundles the published `dist` of every package through Vite's own `build()`, minified, as a Vite 8 app gets it. Only the framework (React, Preact) is left out. Sizes are in bytes, minified; gzip is reported beside them.

- **Import-time code,** one row per library entry (an export with `types`): the code an entry runs when it's imported, measured with side effects assumed, because `sideEffects: false` would let a bundler drop it. Each entry is measured on its own, with the other packages left out.
- **App bundles:** what a host page, a contracts module and an isolate import (`APPS` in `bundle-size.ts`).
- **Scripts:** the files an app loads by URL rather than importing: the bus worker, the isolate bootstrap and worker, and the devtools panel. The panel exports an isolate instead of running code on load, so it is measured through an entry that uses its default export.

It also checks that each script is named in its package's `sideEffects`, by both its `./src/` and its `./dist/` path, so no bundler drops the code it runs on load.

## Budgets

Each item has a budget in `budgets.json`: its size when it was recorded plus 5%, rounded up to the next 0.5 KB.

- **Import-time code that's 0 B** has a 0 B budget, so any code an entry starts to run on import fails the check.
- **An entry with a few bytes** has a budget of 0.5 KB, so growth smaller than that gap doesn't fail it.

## Running it

```bash
pnpm build
pnpm bench:bundle            # check, as CI does after the build
pnpm bench:bundle --record   # measure, set every budget again, rewrite the table below
```

A PR that crosses a budget runs `--record` and says in its description why the size grew.

## Recorded

<!-- table:start -->
Recorded 2026-12-09: Isoloop `0.3.0-next.3`, Vite 8.3.8 (Rolldown 1.2.18), minified, with only the framework left out.

The `@isoloop/runtime/bootstrap` and `@isoloop/runtime/worker` rows were measured again on 2026-12-16, with the pool hub (#629), on the same Vite. The `@isoloop/bus/worker` row was measured again on 2026-12-24, with the size of `Blob`s and `File`s in the inspection feed (#556), on the same Vite. The three `host page` rows were measured again on 2027-01-01, with the kernel and the bus controller split into smaller files (M11 Pure kernel core), on Vite 8.4.5. The `host page, watch chunk` row was measured again the same day; that split doesn't change it.

| Item | Minified | Gzipped | Budget |
| --- | --- | --- | --- |
| import-time · @isoloop/balancer | 22 B | 42 B | 512 B |
| import-time · @isoloop/bus | 49 B | 56 B | 512 B |
| import-time · @isoloop/bus/testing | 0 B | 0 B | 0 B |
| import-time · @isoloop/codec | 1.6 KB | 798 B | 2.0 KB |
| import-time · @isoloop/devtools | 0 B | 0 B | 0 B |
| import-time · @isoloop/dom/worker | 15.4 KB | 4.9 KB | 16.5 KB |
| import-time · @isoloop/dom/host | 0 B | 0 B | 0 B |
| import-time · @isoloop/dom/testing | 15.4 KB | 4.9 KB | 16.5 KB |
| import-time · @isoloop/dom/testing/worker | 15.7 KB | 5.0 KB | 16.5 KB |
| import-time · @isoloop/federation | 0 B | 0 B | 0 B |
| import-time · @isoloop/federation/loader | 35 B | 55 B | 512 B |
| import-time · @isoloop/host | 143 B | 140 B | 512 B |
| import-time · @isoloop/host/dev-mcp | 26 B | 46 B | 512 B |
| import-time · @isoloop/preact | 119 B | 106 B | 512 B |
| import-time · @isoloop/protocol | 1.3 KB | 732 B | 1.5 KB |
| import-time · @isoloop/protocol/watches | 0 B | 0 B | 0 B |
| import-time · @isoloop/react | 122 B | 109 B | 512 B |
| import-time · @isoloop/runtime | 127 B | 109 B | 512 B |
| import-time · @isoloop/runtime/testing | 26 B | 46 B | 512 B |
| import-time · @isoloop/vite | 18 B | 38 B | 512 B |
| import-time · @isoloop/webmcp | 22 B | 42 B | 512 B |
| app · host page | 84.7 KB | 30.0 KB | 87.5 KB |
| app · host page with devtools | 86.3 KB | 30.6 KB | 89.5 KB |
| app · host page with the balancer | 101.6 KB | 35.9 KB | 104.0 KB |
| app · contracts module | 4.0 KB | 1.7 KB | 4.5 KB |
| app · React isolate | 3.2 KB | 1.7 KB | 3.5 KB |
| app · Preact isolate | 3.5 KB | 1.8 KB | 4.0 KB |
| app · vanilla isolate | 1.5 KB | 843 B | 2.0 KB |
| app · host page, watch chunk | 7.8 KB | 3.1 KB | 8.0 KB |
| script · @isoloop/bus/worker | 76.3 KB | 25.8 KB | 80.5 KB |
| script · @isoloop/devtools/panel | 69.9 KB | 24.0 KB | 73.0 KB |
| script · @isoloop/runtime/bootstrap | 55.5 KB | 19.2 KB | 58.5 KB |
| script · @isoloop/runtime/worker | 56.0 KB | 19.3 KB | 59.0 KB |
<!-- table:end -->

The React and Preact isolate rows and budgets were measured again on 2026-11-26, on `main` at `0.1.0` with Vite 8.3.8, when `useTopic` began sharing one subscription per topic (#410): 2.7 KB to 3.2 KB for React and 2.9 KB to 3.5 KB for Preact, minified. The bus worker row and budget were measured again on 2026-11-27, on `main` at `0.1.0` with Vite 8.3.8, when the bus worker began serving watches: 59.3 KB to 64.4 KB minified, 20.6 KB to 22.1 KB gzipped, against `main` measured the same day. The isolate runtime rows and budgets were measured again on 2026-11-27, the same way, when the runtime began serving `ctx.bus.watch`: 43.2 KB to 46.7 KB minified for the bootstrap and 43.7 KB to 47.1 KB for the worker, 15.2 KB to 16.4 KB and 15.3 KB to 16.5 KB gzipped, against `main` measured the same day. Every row was measured again on 2026-12-05, at `0.3.0-next.0`, when the bus worker's delivery counter pushed its row 107 B over its budget. Only the bus worker's budget was set again (69,632 B to 73,728 B); the other rows kept their budgets, since none crossed. The bus worker grew 66,697 B to 69,739 B minified across three changes: adaptive delivery +898 B, grouped publishes +1,055 B, the delivery counter +1,089 B (+383 B gzipped). The host page rows grew 714–723 B with adaptive delivery, 11 B with grouped publishes and 158 B with the counter; the isolate runtime rows grew 367–368 B with grouped publishes. The two `@isoloop/federation` rows were added on 2026-12-07, at `0.3.0-next.1`, when the package was created; no other budget was set again. Every row was measured again on 2026-12-09, at `0.3.0-next.3`, when `kernel.respond` pushed the three host page rows over their budgets. Only those three budgets were set again (78,336 B to 83,968 B, 79,872 B to 85,504 B and 94,208 B to 99,328 B); the other rows kept theirs. Against `main` measured the same day, `kernel.respond` adds 4,239 B to the host page (75,355 B to 79,594 B minified), 4,238 B with devtools and 4,245 B with the balancer.

The devtools panel row was measured wrong until 2026-12-06 (#592): the bench built `panel.js` as an app entry, nothing used its default export, and the bundler dropped the panel and its views, leaving a 13.1 KB stub (budget 14.0 KB) that never changed. It now builds an entry that imports the panel and uses its default export, as an app loads it, and the bundle contains the views (`Subscriptions`, `defineIsolate`): 70,845 B minified, 23.7 KB gzipped, budget set again to 74,752 B. Only this row was set again. The check also fails a `USED_SCRIPTS` row that measures under half of its file's size.

The host's watch code became its own chunk on 2026-12-07, at `0.3.0-next.1`. App rows now count the chunks a page loads at once, the entry and what it imports statically; the `host page, watch chunk` row is what a dynamic `import()` loads later. A page that doesn't call `kernel.watch` went from 76,209 B to 74,300 B minified (26,700 B to 26,142 B gzipped), measured the same day against `main`. The new row's budget was added by hand; no other budget was set again. The guard also builds a host page with `kernel.watch` and one without, and fails if the one without carries the string `unwatch` (the wire name of a watch's `unwatch` message, which only the watch code writes) in a chunk it loads at once, or if the one with has no chunk of its own carrying it.

The host page and watch chunk budgets were set again on 2026-12-07, at `0.3.0-next.1`, after #621 and #622 merged without being measured together. #621 moved the watch code into its own chunk and set that row's budget to 4,608 B; #622 added about 3.3 KB to that code and raised the host page budgets while the code was still in the page. The watch chunk now measures 7,559 B minified (2,995 B gzipped), budget 8,192 B. The host page budgets came back down by the rule: `host page` 83,968 B to 78,336 B, `host page with devtools` 85,504 B to 79,872 B, `host page with the balancer` 99,328 B to 94,208 B. The runtime bootstrap and worker budgets #622 raised still follow the rule and stay. No other budget was set again.

The bus worker's budget was set again on 2026-12-24, at `0.3.0-next.5`, when the inspection feed began giving the size of the `Blob`s and `File`s in a record (#556). Against `main` measured the same day, that adds 506 B minified and 131 B gzipped (77,673 B to 78,179 B minified). `main` was 151 B under the old budget. The budget went from 77,824 B to 82,432 B by the rule; no other budget was set again.

The budget of the host page with the balancer was set again on 2026-12-30, at `0.3.0-next.5`, when the bus controller's recovery became a step function in a file of its own (M11 Pure kernel core). It went from 99,328 B to 106,496 B by the rule; the page was 40 B under the old budget before that change. Against the milestone's branch measured the same day, the change adds 1,813 B minified to that page (99,288 B to 101,101 B), 1,811 B to the host page (82,001 B to 83,812 B) and 1,813 B with devtools (83,596 B to 85,409 B). Gzipped, that is 544 B, 566 B and 580 B. The other two pages stay within their budgets; no other budget was set again.

The budgets of the host page and the host page with devtools were set again on 2026-12-30, at `0.3.0-next.5`, when the code that puts isolates to sleep and wakes them moved out of the kernel to files of its own, with the wake queue as a step function (M11 Pure kernel core). They went from 83,968 B to 89,600 B and from 85,504 B to 91,648 B by the rule; the pages were 156 B and 95 B under the old budgets before that change. Against the milestone's branch measured the same day, the change adds 1,516 B minified to each of the three host pages: 83,812 B to 85,328 B for the host page, 85,409 B to 86,925 B with devtools and 101,101 B to 102,617 B with the balancer. Gzipped, that is 568 B, 565 B and 570 B. The page with the balancer stays within its budget; no other budget was set again.
