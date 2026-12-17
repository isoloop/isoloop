# M8: Watchers

**Goal:** a second way to read a topic. A **watcher** gets only the current value per key, never the stream, so readers that only show state stop paying for records they never show. Publishers, contracts, grants and existing subscribers don't change.

**Done when:** `bus.watch`, `kernel.watch` (amended 2026-11-26), `useWatch` in both adapters and the devtools rows ship in `0.2.0` as `@experimental`; on markets, where ticks outrun painting, watchers send fewer messages than `useTopic` for the same widgets; on plant, slow topics cost no more than they do today; and the equivalence tests pass. Measured on bench machine 1 and written up, whatever it shows.

**Depends on:** 0.1 ([M4](m4-devtools-release.md)). `bus.watch` and `useWatch` add to the isolate seam, which [ADR 0019](../adr/0019-versioning-and-releases.md) allows only in a minor. Its phases ship across three minors (the [releases table](roadmap.md#releases)): W1 in `0.2.0`, W2 in `0.3.0` with the other bus work, and W3 in `0.4.0` next to [M5 Shared-memory engine](m5-shared-memory-engine.md).

**Status:** proposed 2026-11-21 in a design exploration; W0 grilled 2026-11-25 (Q1–Q30, yes to all). [ADR 0023](../adr/0023-watchers.md) accepted 2026-11-25; W1 can start. Tasks 2 to 8 merged 2026-11-27 (#475, #476, #478, #480, #481, #486, #485, #487); the gaps they found are settled in the ADR's four 2026-11-27 amendments. Task 10 (the plant probe, isoloop/web#355) and the plant half of task 11 (isoloop/web#360: every record reached its watcher on all three engines, no cost beyond the spread between rounds) merged 2026-11-28 and 2026-11-29. Task 9 (isoloop/web#345) failed the markets WebKit parity test under `placement=one` on CI (isoloop/web#352): `useWatch` settled each view at once, so it rendered about once per record instead of once per frame; fixed in #535 (ADR 0023 points 21 and 22 amended). Task 9 (isoloop/web#345) merged 2026-11-29 on `0.2.0-next.1`, once isoloop/web#352 turned out to be the parity test's settle check (fixed in isoloop/web#365; `main` failed it too). Task 11 measured on bench machine 1 and written up (isoloop/web#360 plant, isoloop/web#367 markets, the post [m8-watchers-w1](../posts/m8-watchers-w1.md)). **W1 delivered 2026-11-30**; it ships with `0.2.0`. See *Done-when check (W1)* below. **W2 grilled 2026-12-07** (Q1–Q24, yes to all; each of the three rounds went through independent review before the maintainer answered): see *Decisions (W2)* and *Tasks (W2)* below, and ADR 0023's 2026-12-07 amendment (points 35 to 48). Task 1, the amendment, accepted 2026-12-07 (#606). **Burst rule grilled 2026-12-16** (Q1–Q6, yes to all), after a burst was found stuck at about 10 views a second while building task 10 (#629, #601): a second ADR 0023 amendment (task 1b, points 20, 22 and 39), accepted 2026-12-16 (#718), then a fix of its own on `main` (task 6b), which lands before task 10. See *Burst rule (W2, 2026-12-16)* below. **Freezing grilled 2026-12-16** in two rounds (Q4 of the first, Q1–Q4 of the second; each round went through independent review before the maintainer answered), while building task 10 (#629): a third ADR 0023 amendment (task 1c, point 40), accepted 2026-12-16 (#721), then a fix of its own on `main` (task 7b), which lands before task 10. See *Freezing (W2, 2026-12-16)* below. W2 tasks 1 to 11 done 2026-12-16 (task 10 #629 the last); task 12 is #725 and #728 (both merged 2026-12-16). Task 13, markets on bench machine 1, merged 2026-12-17 (isoloop/web#468), and its results were grilled the same day (Q1–Q7, answered by an independent review's recommendations under the maintainer's approval to finish W2 that way). **W2 delivered 2026-12-17**; it ships with `0.3.0`. See *Done-when check (W2)* below. Task 13b, watchers against subscriptions measured again after W2, merged 2026-12-17 ([isoloop/web#470](https://github.com/isoloop/web/pull/470)); its figures are in the 2026-12-17 note in *Done-when check (W1)*.

## Phases

| Phase | Ships in | Scope | Gate before the next phase |
| --- | --- | --- | --- |
| W0 Decide | ADR | [ADR 0023](../adr/0023-watchers.md) | ADR accepted |
| W1 Watchers | `0.2.0`, `@experimental` | Views built from the log in the bus worker; `watch`, `view` and `unwatch` messages, `seen` at once in a burst and in `commits` otherwise; `bus.watch`; `useWatch`; the dev warning; devtools rows with the conflation ratio in plain words | Markets: fewer messages. Plant: no regression. Equivalence tests pass |
| W2 Pools and wake | `0.3.0` | One watch per pool worker, values handed to members read-only; wake from suspension from a snapshot. The host loads its watch code on the first `kernel.watch`, so pages that never watch don't carry it (ADR 0023, Consequences). Grilled 2026-12-07 (*Decisions (W2)*) | Wake cost flat as topics grow. Pool tests pass (made concrete in *Decisions (W2)*, 7) |
| W3 Shared slots | `0.4.0` | One `SharedArrayBuffer` per topic, written only by the bus worker under a sequence lock; message fallback when the page isn't cross-origin isolated. Uses [M5](m5-shared-memory-engine.md)'s cross-origin isolated setup, and ships whether or not M5's engine wins. Slot sizes decided in an amendment to ADR 0023 first | No messages per update. Torn-read fuzz test clean. Faster than messages |

On markets, measured again after W2, a watcher posts about as many messages as subscriptions under `own` and fewer under `teams` (the 2026-12-17 note in *Done-when check (W1)*). W2 and W3 optimise the same API.

## Done-when check (W1), 2026-11-30

- **`bus.watch`, `kernel.watch`, `useWatch` in both adapters and the devtools rows, `@experimental`:** in `0.2.0-next.1` (#475, #476, #478, #480, #481, #485, #535). They ship in `0.2.0` when it's released.
- **Markets, fewer messages than `useTopic` for the same widgets:** yes. 8 to 12 % fewer port messages on every engine and placement measured, for example 2,475 → 2,177 a second on WebKit under `placement=one`, with the same records published (isoloop/web#367). The saving comes from many values travelling in one `view`; values sent were 99 to 100 % of records, since markets' price keys mostly change between frames.
- **Markets, fewer messages than subscriptions for the same widgets, measured again on `main` after the burst-rule fix (#719) and W2 (isoloop/web#470), 2026-12-17:** in part. Under `own` the totals are about equal (watcher minus subscriptions between −11 and +9 a second on three engines). Under `teams`, 62 to 210 fewer a second (3.8 to 13.7 %) on all three engines; the 210 is WebKit, whose pooled watch gets about 6 views a second (#733). Under `one`, 33 fewer (2.9 %) on Firefox; on Chromium and WebKit the gap crosses zero. W1's 8 to 12 % was measured on `0.2.0-next.1`, before the fix and before M10 Bus pacing changed how the bus delivers records, so the two runs differ by more than the fix.
- **Plant, slow topics cost no more than today:** yes. With the health score on `useWatch`, every record reached its watcher on all three engines, and no cost showed beyond the spread between rounds (isoloop/web#360). One gap is unexplained and noted there: Firefox recovery after a 3 s block at 5 kHz, a median of +694 ms in 4 of 5 rounds.
- **The equivalence tests pass:** the property tests and the E2E on three engines (#486) run in CI.
- **Measured on bench machine 1 and written up:** isoloop/web#360, isoloop/web#367 and the post [m8-watchers-w1](../posts/m8-watchers-w1.md).
- **The changesets:** minor entries for runtime, host, react, preact, bus and protocol, carried in the `0.2.0-next.N` prereleases.

Found on the way, not part of W1: `useWatch` rendered about once per record until #535; a shared worker blocks for 0.5 to 2.4 s on CI's VMs (#540); the trades table can lose records under `placement=one` on slow machines, with no watchers (isoloop/web#366).

## Done-when check (W2), 2026-12-17

The phase's gate (wake cost flat as topics grow, pool tests pass) as *Decisions (W2)* 7 makes it concrete, then the scope.

- **The CI bus bench asserts records read on wake, with the records added while asleep fixed and the log at 1k, 10k and 100k:** yes, #725 (`bench/wake`, `pnpm bench:wake`, in CI's `bench` job). 100 keys and 1,000 records appended while the watcher sleeps; each count is asserted exactly, and the time of each wake is reported, not asserted. Records read at 1k / 10k / 100k:
  - a headless sleeper on every key: 1,100 / 1,100 / 1,100;
  - a keyed sleeper through 1,000 records on other keys, then one on its key: 1,002 / 1,002 / 1,002, with no wake from the other keys;
  - a visual isolate: 1,100 / 1,100 / 1,100, and the bus doesn't wake it;
  - the first wake after a bus restart: 2,000 / 11,000 / 101,000. This one isn't flat, as *Decisions (W2)* 7 says: a restarted bus has no snapshot map, so it reads the retained log once. The next wake is 1,100 again.
- **The pool tests:** yes, #629 (`packages/host/src/kernel/pool-watch.test.ts`, with a real kernel, runtime and bus worker). One view built in the bus per change (three changes read by two members add 3 to the topic's `values`, not 6); each member gets only its keys; a member leaving while the other reads on; a member moved to another pool the way the balancer moves one (stop, then spawn through `claimPools`, not through `createBalancer`). The hub's own unit tests are in `packages/runtime/src/bus/hub.test.ts`.
- **Markets under `placement=one` and `teams` on bench machine 1, before and after, written up:** yes, task 13 (isoloop/web#468). After W2 the two price tables share one watch per pool worker, so the values sent on `prices.v1` halve (about 320 → 160 a second, 348 → 174 on Firefox) on all three engines and both placements, with the same 460 records a second. The page and its workers post 65 to 110 fewer messages a second on Chromium and Firefox (5 to 7 %); on WebKit the change stays within the spread between rounds. CPU, memory, typing and frames stay within the spread; the page loads 5 KB more JavaScript, gzipped. The burst-rule fix, measured on its own before W2, takes the price tables' `view` from about 15 to about 105 a second on Chromium, at about 10 pp more main-thread CPU and 14 pp more renderer CPU (in `limits.md`).
- **One watch per pool worker, values handed to members read-only:** #620 (the `@isoloop/protocol/watches` entry), #622 (members in the shared watch code, the 100 ms deadline), #626 (the bus side of the hub), #628 (the host's hub port per pool worker), #629 (the runtime hub, freezing on apply); freezing in #619, into `Map` and `Set` entries in #722, and into a frozen `Map` or `Set` in #729.
- **Waking from a snapshot:** #618 (snapshot maps caught up and kept for suspended isolates), #624 (keyed sleepers wake only on their keys).
- **The host loads its watch code on the first `kernel.watch`:** #621, with the Vite bundle guard; budgets in #625.
- **Devtools rows:** #627 (member watches, the per-hub ratio, kept snapshot maps).
- **The guide and TSDoc:** #629 (*In a pool*), #728 (freezing in the limits, the deadline, waking, a visual isolate's frame rate, `limits.md`).
- **The changesets:** #618, #619, #621, #624, #626, #627 and #628 are in `0.3.0-next.2`; #719, #722, #629, #728 and #729 came after `0.3.0-next.4`, the latest preview, and aren't in one yet. #620, #622, #625 and #725 carry `no-changeset`: #620 and #622 moved and extended `@internal` watch code (the `@isoloop/protocol/watches` entry, and #620 the host and runtime callers), #625 changed bench budgets, and #725 added tests, a bench and code comments.
- **The rules:** every W2 rule has its `built` events, and `watch.w2-pools-wake` has one for #629. They stay `decided` until `0.3.0`'s version PR runs `rules:ship`. The W1 rules W2 changed have their `amended` events (#720 and the task PRs).

Found on the way: a burst stuck at about 10 views a second (#601; amendment #718, fix #719); the freeze walk skipping `Map` and `Set` entries (amendment #721, fix #722); a refused `join` dropping another member's pending `join` on the same topic, fixed in #629; a rewatch keeping the topic's burst clocks, pinned by tests in #725; in task 13, the CPU the fix's extra renders cost (#732) and WebKit's watches at 9 to 14 views a second, about 6 after W2 (#733); on Firefox under `one`, recovery after a block falls into two groups, about 3,100 ms and about 3,850 ms, in every build, and 30 rounds didn't separate the builds before and after W2 (isoloop/web#470).

## Decisions (2026-11-25, grilled; maintainer, yes to all)

[ADR 0023](../adr/0023-watchers.md) has them in full.

1. **`useTopic` stays a stream.** W1 adds `useWatch` beside it: no break, no codemod in `0.2.0`. Folding `useTopic` onto a watcher is decided when watchers go stable.
2. **Values per key.** `bus.watch(topic, onView, { keys? })` with the view a `ReadonlyMap`; `useWatch(topic)` returns the map, `useWatch(topic, { key })` one value. The `keys` filter ships in W1.
3. **A key clears when retention removes its newest record,** so a watcher on a quiet bus holds what a stream reader from `earliest` ends with.
4. **At most one view in flight per watch,** newest wins. The constants are fixed and internal in `0.2.0`.
5. **A view is settled** when `onView` returns, or after the adapter commits the render (a layout effect).
6. **Reattach after a bus restart** with `have`, the versions held; a lost memory topic resets the view to empty.
7. **The subscribe grant; many watches per topic per isolate,** run by the client over one bus watch with the union of their keys.
8. **No `kernel.watch`** until there's a use case.
9. **W3 slot sizes** wait for an amendment before W3.
10. **Devtools rows per topic:** watches, live keys, transport, conflation ratio, added to the inspection feed under the `inspect` grant.
11. **`seen` travels in ADR 0016's `commits`,** once per commit interval; no new timer (refined by 22).
12. **`onView(view, changed)`,** `changed` the keys added, updated or cleared; `bus.watch` returns `unwatch()`.
13. **Records with no key share the `null` key.**
14. **Values decoded like a `deliver`,** not frozen; a key's version is its record's offset, not visible to apps.
15. **Names `bus.watch` and `useWatch`,** with "a watcher skips values" as the first line of the TSDoc and of the guide.
16. **The done-when's apps:** markets' state-only widgets move to `useWatch`; plant keeps `useTopic`, with one probe widget on a slow topic on `useWatch`.
17. **ADR 0023 and this plan in one PR,** to the maintainer as Proposed.
18. **No compacted delete exists;** if one is added, it clears the key as retention does.
19. **An async `onView`** is settled when its promise settles.
20. **The first snapshot isn't paced:** parts of at most 512 values back to back, `onView` once after the last.
21. **Wake:** a full snapshot to the new worker; a changed key wakes a suspended headless isolate; a view counts as delivered for the idle rule.
22. **No `reset` message for a watch;** an empty snapshot after a restart is the reset.
23. **A watch and a subscription on one topic are independent.**
24. **The risk, worded right:** a component sees the latest with either hook; the trap is code that needs every value (history, sums, counts). The guide opens with "Need history, sums or counts? Use `subscribe`", with a sparkline; devtools say "showed 1 of every 40 values".
25. **The burst rule:** a view arriving less than one commit interval after the previous one gets `seen` at once, once settled; any other view's `seen` rides in `commits`.
26. **The bus worker points at the log's records, no copies;** dev mode warns once when an unfiltered watch holds over 1,000 keys.
27. **No work on append:** a view is built when sent, from the log between the watch's last sent offset and the tail, newest per key. The snapshot map is for attach only.
28. **The guide's table:** show latest → `useWatch`; react to every record → `subscribe`; one topic in one component → either. `useTopic`'s TSDoc links it.
29. **No fallback over `subscribe` on an older host.** ADR 0012 stays unchanged: a `0.2` isolate fails on a `0.1` host at start with `runtime-too-old`, naming both versions, and the ADR states that as a cost.
30. **Expired keys:** each watch keeps the last version sent per key, as pointers to log records; a key below the oldest retained offset with no newer record clears in the next view; on `time` topics the retention pass marks the affected watches. Memory per watch per key, bounded by `keys`, shown in devtools.

## Tasks (W1)

| # | Task | When | Repo | Files | Tests | Depends on |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | ADR 0023 and this plan, to the maintainer | this PR | library | `docs/adr/0023-watchers.md`, `docs/adr/README.md`, `docs/plans/m8-watchers.md`, `docs/plans/README.md` | — (maintainer) | the grilling |
| 2 | **Protocol:** `watch`, `view`, `unwatch` and `commits.seen` in the bus port types and guards (ADR 0023, point 13) | after 1 is accepted | library | `packages/protocol/src/messages/bus.ts` | unit: guards accept the new messages and reject malformed ones | 1 |
| 3 | **Watches in the bus worker:** nothing on append beyond noting news for idle watches; a view built when sent, from the log between the watch's last sent offset and the tail, newest per key; per watch the last sent version per key, as pointers to log records; clears from the oldest retained offset, and the `time` pass marking watches whose keys fell out; the snapshot map read once on a topic's first watch, dropped 5 s after its last; one view in flight, snapshot parts of 512; `have` on a new `watch`; the dev warning past 1,000 keys on an unfiltered watch; refused without a subscribe grant | after 2 | library | `packages/bus/src/broker/`, `packages/bus/src/server/server.ts` | unit on the broker: snapshot, newest wins under an unseen view, `keys` filter, `null` key, clears on `last-n` and on `time` with no append, compacted topic keeping its keys, `have` sending only the difference, grace, the dev warning once, `forbidden`. Bench: append throughput with and without a watcher on the topic, in `bench/throughput` | 2 |
| 4 | **`ctx.bus.watch` in `@isoloop/runtime`:** `more` on `view` in the protocol and the bus, and `onView` after the part without it (amended 2026-11-27); a new `watch` drops the topic's pending `seen`; the task 2 placeholder in `bus-client.ts` replaced; the client's multiplexing (one bus watch per topic per port, union of keys, per-watch `onView`), the burst rule (`seen` at once for a view less than one commit interval after the previous, otherwise in the committer's `commits`), reattach with `have` after a bus restart, the reset to empty for a lost memory topic; a watch counts towards wake and idle like a subscription; TSDoc, `@experimental` | after 3 | library | `packages/runtime/src/bus/bus-client.ts`, `packages/runtime/src/isolate/` | unit: two watches with different keys share a bus watch and get only their keys; `seen` waits for every local watch; a slow topic sends `seen` in `commits` with no extra message; a burst sends it at once; an async `onView`; reattach; reset. Browser: a bus restart with a persistent and a memory topic | 3 |
| 5 | **`useWatch` in `@isoloop/react` and `@isoloop/preact`,** both forms, `seen` after commit in a layout effect, StrictMode leaving one watch; built on the adapters' `hooks/shared-topic.ts` ref count, which `useTopic` uses since #410; TSDoc, `@experimental` | after 4 | library | `packages/react/src/hooks/`, `packages/preact/src/hooks/` | the adapter conformance suite gains watcher cases (two components on one topic, one key, the `null` key, a reset, a render that never commits sends no `seen`) | 4 |
| 5b | **`kernel.watch` in `@isoloop/host`** (ADR 0023, points 30 to 34, amended 2026-11-26): the same signature as `ctx.bus.watch`, over a host connection to the bus, the host's watches on one topic sharing one bus watch, `seen` when `onView` settles with the burst rule, reattach with `have` after a bus restart, counted in the devtools rows; TSDoc, `@experimental` | after 4 | library | `packages/host/src/kernel/kernel.ts`, `packages/host/src/bus/controller.ts` | unit: two host watches with different keys share a bus watch; `seen` after an async `onView`; reattach and reset after a bus restart. Browser: the host's view matches an isolate's on the same topic | 4 |
| 6 | **The equivalence tests:** a property test that, for random publishes with random keys and each retention kind, a watcher on a quiet bus holds the same value per key as a stream reader from `earliest`; and the same across a bus restart and a wake | after 4 | library | `packages/bus/src/`, `packages/runtime/src/bus/` | property tests in CI; an E2E on all three engines with a restart and a wake | 4 |
| 7 | **Inspection and devtools rows:** `BusMetrics` per topic gains watches, live keys, transport, and the records appended and values delivered to watchers (ADR 0020, decision 7); the devtools bus view shows them, with the ratio in plain words ("showed 1 of every 40 values") | after 4 | library | `packages/protocol/src/messages/control.ts`, `packages/bus/src/server/server.ts`, `packages/host/src/inspect/`, `packages/devtools/src/views/` | unit on the metrics; the devtools E2E shows a watched topic's row | 4 |
| 8 | **Guide page:** opens with "Need history, sums or counts? Use `subscribe`", with a sparkline as the example; then the table (show the latest value → `useWatch`; react to every record → `subscribe`; one topic in one component → either); `bus.md` links to it and `useTopic`'s TSDoc links the table; `useWatch` and `UseWatchOptions` move from `referenceOnly` in `map.json` to this page; `limits.md` states the costs from ADR 0023 with their limits (values in between skipped, the second value after a quiet spell up to one commit interval late, an entry for every retained key on an unfiltered watch, a `0.2.0` host needed) | after 5 | library | `docs/guide/` (new page, `bus.md`, `limits.md`, `map.json`) | `docs:check` | 5 |
| 9 | **Markets:** the state-only widgets move from `useTopic` to `useWatch` on `0.2.0-next.N` | after 5, on a preview | web | `apps/dashboards/markets/` | the app's E2E; message counts in the devtools rows | 5 |
| 10 | **Plant probe:** one probe widget on a slow topic on `useWatch`, the rest unchanged | after 5, on a preview | web | `apps/dashboards/plant/` | the app's E2E | 5 |
| 11 | **Bench and write-up:** markets (`useTopic` against `useWatch`, port messages per second and renderer CPU) and the plant probe, on bench machine 1, whatever it shows | after 9 and 10 | web | `apps/dashboards/*/comparison/`, a post | — (maintainer reviews the write-up) | 9, 10 |
| 12 | **`0.2.0` changesets and the done-when check:** minor changesets for runtime, host, react, preact, bus and protocol; the plans README row | with the release | library | `.changeset/`, `docs/plans/README.md` | CI | 2–11 |

Tasks 6 and 7 run in parallel after 4. Tasks 9 and 10 need a `0.2.0-next.N` on npm with tasks 2–5 in it.

## Decisions (W2, 2026-12-07, grilled; maintainer, yes to all)

Three rounds, Q1–Q24. Each round's recommendations were checked against the code in independent review before the maintainer answered, and its corrections were folded in. [ADR 0023](../adr/0023-watchers.md)'s 2026-12-07 amendment has them in full, as points 35 to 48 and amendments to points 6, 11 to 14, 16, 19 to 21, 23 to 25, 28 and 34.

1. **One hub connection per pool worker** (Q1, Q13, Q19; point 35). A bus port of the worker's own, opened when the worker starts and sent in its own message, runs one instance of the shared watch code; members' watches are its locals. Own workers and the host keep W1's shape. Not taken: views on one member's port, which breaks point 13's ordering, and grouping in the runtime alone.
2. **Members name their pool at `attach`, with a token per instance** (Q10, Q17; point 36). `join` and `leave` on the hub's port, for every member's watch; the bus holds a `join` that arrives before its `attach`.
3. **Grants per member at `join`** (Q10, Q22; point 37). A member is served only after its join is accepted; a refused join fails that member alone.
4. **Joining and leaving** (Q10, Q18; point 38). A covered join is served from the hub's values; a join with new keys re-watches with `have`; the union shrinks 5 s after a leave, and views touching only unread keys meanwhile settle on the commit interval; the bus ends the hub's watch on a topic when its last member leaves.
5. **A 100 ms deadline per member** (Q11; point 39). A member that hasn't settled a view is skipped and gets one merged view later; within a member, point 21 is unchanged. It covers a hidden page, where a visual member gets no frames.
6. **Values frozen** (Q2, Q12, Q23; point 40). Once, deeply, when the hub applies a view; dev mode freezes in every placement. Typed arrays and `DataView` skipped; `ArrayBuffer`, `Map`, `Set` and `Date` a documented gap; no copies. *(Amended 2026-12-16: only plain objects and arrays are frozen; a `Map`'s keys and values and a `Set`'s members are frozen too, but not the `Map` or `Set` itself; any other object, `RegExp` and `Error` included, is a documented gap; see the freezing section below.)* The freezing code is passed in, so the host's lazy entry doesn't carry it.
7. **The done-when, made concrete** (Q7). A CI bus bench asserts records read on wake (time reported), with the records added while asleep fixed and the retained log at 1k, 10k and 100k records; it also covers a keyed sleeper through heavy traffic, a visual isolate's wake, and a wake right after a bus restart, stated as not flat. A pool test asserts one view built in the bus per change, each member getting only its keys, and a member leaving and being moved by the balancer. Markets under `placement=one` and `teams` measured on bench machine 1 before and after, and written up.
8. **Busy time and idleness per member** (Q8, Q9; point 41). `onView` billed to its member; the hub's work split among the members whose keys changed; a view is a delivery only for the members it called.
9. **Stopping and sleeping** (Q18, Q19, Q20; point 42). A member's watches end after its shutdown handlers settle; no `leave` on suspend, so its `detach` with `wake` makes its own sleeper entries; the hub's detach is plain.
10. **Errors per member** (Q22; point 43), and **reattach** (Q15; point 44): the pool's hub rebinds as a whole and re-sends its joins before each `watch`.
11. **Waking from a kept snapshot map** (Q3; point 45). Caught up on every use; kept while any suspended isolate, visual included, had a watch on the topic.
12. **Keyed sleepers wake only for their keys** (Q4; point 46), one lookup per append on topics that have one.
13. **The host's watch code loads lazily** (Q5, Q21, Q23; point 47), from an `@internal` `@isoloop/protocol/watches` entry that also holds a watch-connection helper the host and the hub share; a Vite bundle guard.
14. **Devtools** (Q14, Q16; point 48). `records` and `values` per hub, member watches as their own figure, kept snapshot maps per topic; the wide-watch warning names the member.
15. **One ADR amendment, reviewed alone** (Q6), and the task table below (Q24). Tasks that change `bootstrap.ts`, `kernel.ts` or the loader start after M9 Large-file editor task L1 (source schemes) merges and reuse its per-worker structure.

## Burst rule (W2, 2026-12-16, grilled; maintainer, yes to all)

Q1–Q6, found while building task 10 (#629): a burst whose second view came one commit interval or more after its first stayed at about one view per interval to its end, and on a port that only watches it always did. [ADR 0023](../adr/0023-watchers.md)'s 2026-12-16 amendment has the measurements.

1. **A view that arrives less than one frame (16 ms), or less than one commit interval if that is shorter, after the previous view's `seen` went out is a burst too** (Q1; points 20 and 22). The fix is in the shared watch code, so the host, own workers and a pool's hub all get it. No wire change. 16 ms joins the fixed constants. Point 39's "about 10 views a second" was the stuck burst; it becomes one view per settled `onView`. Not taken: one commit interval instead of 16 ms, a flag from the bus, and keeping it as it is.
2. **A visual isolate's `useWatch` keeps pacing on its worker's frames** (Q2; point 21 unchanged). The watchers guide says a visual isolate in a worker renders at its worker's frame rate (task 12). Settling on the page's paint is looked at again only if task 13 shows the extra renders cost something. *(2026-12-17, decided after task 13: W2 has no page-paint settle. The extra renders cost CPU on Chromium, but task 13 found no renders beyond the page's paint, so a settle on it would cap a rate already under the page's. `useWatch` keeps pacing on its worker's frames; whether that costs too much when the page can't keep up is followed up in #732.)*
3. **The adapters' pacing test counts its worker's frames** (Q3): renders at most worker frames + 5, and at least half of them, so a stuck burst fails.
4. **The fix and the new test bound go in one PR on `main`, before task 10** (Q4), closing #601, with `Site impact: update needed` for the W1 post's figures, which were measured before the fix. Task 10 stays on hold until that PR has merged and task 10 is up to date with it, green and verified at its head; then task 10 goes back to the maintainer.
5. **The amendment first, reviewed alone** (Q5), then the fix.
6. **Task 13's "before"** (Q6) is the commit before W2's first code PR (the parent of #620's 52ad1f2) with the fix applied for the run, against `main` with the fix; the same commit without the fix is a third column, so the fix's own effect is in the write-up too. The write-up says W1's figures were measured before the fix.

## Freezing (W2, 2026-12-16, grilled; maintainer, the recommendations in both rounds)

Two rounds, found while building task 10 (#629): the freeze walk skipped a `Map` or `Set` whole, so a `Map` of objects could be changed by one member under another, and point 40 said that `ArrayBuffer`, `Map`, `Set` and `Date` "can be frozen as objects", which the code never did. [ADR 0023](../adr/0023-watchers.md)'s second 2026-12-16 amendment has the new point 40.

1. **The walk goes into `Map` and `Set` entries, keys included** (first round, Q4; point 40). The `Map` or `Set` itself still changes through `set`, `add`, `delete` and `clear`, a documented gap. This changes *Decisions (W2)* 6 (Q12) for `Map` and `Set`. Not taken: documenting it with no walk.
2. **Only plain objects and arrays are frozen** (second round, Q2). `ArrayBuffer`, `Map`, `Set` and `Date` aren't frozen as objects, so `Object.isFrozen` never says yes about a `Map`, `Set`, `Date` or `ArrayBuffer` that can still change; point 40 is corrected. Not taken: freezing them as objects.
3. **`RegExp` and `Error` are named in the gap** (second round, Q3): a frozen `g` or `y` regex throws on `exec`; an `Error` stays unfrozen and isn't walked, so what its `cause` holds is frozen only if the value also reaches it another way. Not taken: freezing an `Error`, or walking only its `cause`.
4. **The cost is stated in words** (second round, Q4), in ADR 0023's Consequences: a value that holds a `Map` or `Set` takes longer to freeze, as an array of the same objects already does. No figures and no bench run for it.
5. **The amendment first, reviewed alone, then the fix on `main` before task 10** (second round, Q1): task 1c, then task 7b. Task 10 picks up the new wording when it takes `main`.

## Tasks (W2)

| # | Task | Depends on | Waits for M9 L1 | Review |
| --- | --- | --- | --- | --- |
| 1 | **ADR 0023 amendment** (points 35 to 48 and the amended points), the rules and this plan | the grilling | no | Maintainer |
| 1b | **ADR 0023 amendment, the burst rule** (points 20, 22 and 39), the rule `watch.burst-after-seen` and this plan | the 2026-12-16 grilling | no | Maintainer |
| 1c | **ADR 0023 amendment, freezing** (point 40 and two costs in Consequences), the rule `watch.pool-values-frozen` and this plan | the 2026-12-16 freezing grilling | no | Maintainer |
| 2 | **`@isoloop/protocol/watches`:** the watch code moved to an `@internal` subpath export, with the watch-connection helper (call ids, the `seen` timer, point 47); the host's watch connection switches to it. Tests: the existing watch tests pass unchanged | 1 | no | Steward |
| 3 | **Host lazy load:** `import()` on the first `kernel.watch`, the queue, the retry that serves queued watches, the synchronous throw without contracts; a bundle guard that builds a Vite app with and without `kernel.watch`; the bundle-size page | 2 | no (a small change to `kernel.ts` or `controller.ts`, either order) | Steward |
| 4 | **Bus, snapshot maps:** caught up on every snapshot use, kept past the grace while a suspended isolate had a watch (a `detach` flag from the host, visual isolates too), a records-read counter for the bench (points 16, 19, 45) | 1 | no | Steward |
| 5 | **Bus, keyed sleepers:** the `Map<key, Set<isolateId>>` index, wake told the record's key (point 46) | 4 | no | Steward |
| 6 | **Shared watch code, members:** locals grouped by member, the 100 ms deadline and the merged view, the 5 s leave grace and its commit-interval settle, `delivered` and `onError` per member, the busy and freeze hooks passed in (points 38, 39, 41, 43); the W1 tests pass unchanged for one group | 2 | no | Steward |
| 6b | **The burst rule fix** (*Burst rule (W2)*, 1, 3 and 4): a view less than 16 ms (or less than one commit interval, if that is shorter) after the previous view's `seen` is a burst, in `packages/protocol/src/topics/watches.ts` and its header comment; the adapters' pacing test bound by its worker's frames; a changeset; closes #601. Tests: a watch-only port's burst isn't stuck, a quiet topic's `seen` still rides on the commits | 1b, 6 | no | Steward |
| 7 | **Freezing:** the deep-freeze helper (stops at frozen values, skips `ArrayBuffer.isView`); freezing in dev for own workers and the host (point 40) | 1 | no | Steward |
| 7b | **Freezing `Map` and `Set` entries** (*Freezing (W2)*): `deepFreeze` walks into a `Map`'s keys and values and a `Set`'s members, and remembers the ones it has entered, so a cycle through one ends; its TSDoc, the `OnView` TSDoc and the watchers guide's list of what isn't frozen; a changeset. Tests: a `Map`'s and a `Set`'s entries frozen, object keys frozen, a cycle through a `Map`, a plain value walked as before | 1c, 7 | no | Steward |
| 8 | **Bus, hub connections:** the pool and token in `attach`; `join` and `leave`, held joins, a grant check per member, ending a hub watch when its last member leaves, per-member sleeper entries at a member's `detach`; the metrics and the wide-watch warning by member (points 35 to 38, 42, 48) | 4, 5 | no | Steward |
| 9 | **Host, hub ports:** a port at pool start and its message, the loader hooks at pool start and end, the rebind after a bus restart, the controller's special case and the ports row (points 35, 42, 44) | 8 | yes (`kernel.ts`, `loader.ts`) | Steward |
| 10 | **Runtime hub:** in `bootstrap.ts` and the bus client, routing members' watches to the hub, the billing hooks, ending a member's watches at shutdown (no `leave` on suspend), freezing on apply (points 35, 40 to 42) | 6, 6b, 7, 7b, 8, 9 | yes (`bootstrap.ts`) | Steward |
| 11 | **Devtools:** member watches, the per-hub ratio, kept snapshot maps per topic (point 48) | 8 | no | Steward |
| 12 | **Tests, bench and guide:** the CI bus bench on records read and the pool tests (*Decisions (W2)*, 7); the watchers guide and `limits.md` (freezing and its gap, the deadline, waking), and in the guide that a visual isolate in a worker renders at its worker's frame rate (*Burst rule (W2)*, 2); TSDoc; changesets | 5, 10 | no | Maintainer (guide) |
| 13 | **Markets on bench machine 1,** before and after, under `placement=one` and `teams`, written up. Three columns (*Burst rule (W2)*, 6): the parent of 52ad1f2 with the fix, `main` with the fix, and the parent of 52ad1f2 without the fix; the write-up says W1's figures were measured before the fix | 10, 6b | no | Maintainer (write-up) |
| 13b | **Watchers against subscriptions on markets, measured again after W2** ([isoloop/web#470](https://github.com/isoloop/web/pull/470)): `useWatch` against `bus.subscribe` for the price tables under `own`, `one` and `teams`, messages and CPU on bench machine 1, and a 30-round recheck of Firefox's recovery under `one` for task 13's two builds. Not part of W2's gate; it re-checks the milestone's done-when on markets | 13 | no | Maintainer (write-up) |

Tasks 2 to 8 and 11 can run alongside M9 Large-file editor task L1. One PR per task; the steward's rows merge on green.

Task 10 (#629) also carries part of task 12: the pool tests of *Decisions (W2)* 7 that need the hub (one view built per change, each member's keys, a member leaving, a member moved as the balancer moves one), and the *In a pool* section of the watchers guide. Task 12 keeps the bench, `limits.md`, the rest of the guide and anything those tests don't cover.

**Open, for the maintainer's review of task 1:** the registry gains W2's rules as `decided` for `0.3.0`, and the W1 rules W2 changes (`watch.values-not-frozen`, `watch.many-watches`, `watch.settled`, `watch.snapshot-grace`, `watch.wake-from-scratch`, `watch.no-work-on-append`, `watch.fixed-constants`, `watch.metrics-rows`, `watch.wide-watch-warning`, `watch.host-shares`) keep their released wording and link the new rules. `rules:ship` doesn't amend them, so the task that builds each change adds their `amended` events in its own PR:

| W1 rule | Amended by task |
| --- | --- |
| `watch.host-shares` | 2 |
| `watch.snapshot-grace` | 4 |
| `watch.wake-from-scratch` | 4, 5 |
| `watch.no-work-on-append` | 5 |
| `watch.fixed-constants` (the hub's two constants) | 6 |
| `watch.burst-rule`, `watch.fixed-constants` (the 16 ms) | 6b |
| `watch.values-not-frozen` | 7 (dev), 7b (`Map` and `Set` entries), 10 (pools) |
| `watch.settled`, `watch.many-watches`, `watch.wide-watch-warning` | 10 |
| `watch.metrics-rows` | 11 (the snapshot map's key count), 10 (member watches) |

Task 6b also adds the `built` event to `watch.burst-after-seen`. Each `amended` event carries the statement it replaces as `prev`. `0.3.0`'s version PR checks that none is left.

Each `built` event, and each `amended` event on a released rule, is dated the UTC day the code that makes it true merged on `main`; the decision's date stays in the `why`.

## Open risks

- **Code that needs every value picks a watcher** (a sparkline, a sum, a count) and loses values without an error. The guide's first sentence and table, the TSDoc's first line and the devtools ratio have to make it obvious.
- **Unfiltered watchers on wide topics** hold an entry for every retained key. Retention bounds it; the dev warning and devtools show it.
- **The plant probe may show a cost** if a slow topic's view and `commits` don't line up as ADR 0023 expects. The probe exists to find that before `0.2.0`.
