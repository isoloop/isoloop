# ADR 0023: Watchers, a second way to read a topic

- **Status:** Accepted 2026-11-25 (proposed the same day), from the M8 Watchers W0 grilling (Q1–Q30, yes to all). Amended 2026-11-26 (accepted the same day): `kernel.watch` in W1 (point 27), from the M9 shop grilling (Q17, Q20, [the plan as it was at 928b1c9](https://github.com/isoloop/isoloop/blob/928b1c9/docs/plans/m9-module-federation.md)), since replaced by [M9 Large-file editor](../plans/m9-large-file-editor.md). Amended 2026-11-27 (accepted the same day): the last part of a snapshot, a memory topic's `have` after a bus restart and a pending `seen` at a new `watch` (points 13, 18 and 23), from three gaps found while building the bus side (isoloop#476), grilled Q1–Q3, yes to all. Amended again 2026-11-27 (accepted the same day): views from a replaced watch and `seen` on a port that sends no `commits` (points 13 and 22), from building the runtime client (isoloop#478), grilled Q1–Q7, yes to all. Amended a third time 2026-11-27 (accepted the same day): how `useWatch` shares, suspends and starts (point 8), where the shared watch code lives and how host watches are counted (points 31 and 34), and the host page's size (Consequences), from building the adapters and the host (isoloop#480, #481), grilled Q1–Q5 each, yes to all. Amended a fourth time 2026-11-27 (accepted the same day): what the watcher rows count (point 25), from building them (isoloop#485), grilled Q1–Q4, yes to all. Amended a fifth time 2026-11-29 (accepted under the maintainer's approval of M8 Watchers W1): a `useWatch` view settles on the frame after its commit (points 21 and 22), from web#352. Amended a sixth time 2026-12-07 (accepted 2026-12-07, #606): W2, pools and wake (points 6, 11 to 14, 16, 19 to 21, 23 to 25, 28 and 34, the host page's size in Consequences, and points 35 to 48), from the M8 Watchers W2 grilling (Q1–Q24, yes to all; each round went through independent review before the maintainer answered). Amended a seventh time 2026-12-16 (accepted 2026-12-16, #718): a view that arrives within one frame of the previous view's `seen` going out is a burst too (points 20, 22 and 39), from a burst that got stuck at about 10 views a second, found while building W2's runtime hub (#629, #601), grilled Q1–Q6, yes to all. Amended an eighth time 2026-12-16 (accepted 2026-12-16, #721): the freeze walk goes into a `Map`'s keys and values and a `Set`'s members, and point 40's list of what isn't frozen is corrected and completed (point 40 and two costs in Consequences), from a gap found while building W2's runtime hub (#629), grilled in two rounds (Q4 of the first, Q1–Q4 of the second; each round went through independent review before the maintainer answered). Clarified 2026-12-16 (#729), from the reviews of W2's runtime hub (#629) and of its guide (#728), with no decision changed: a view 16 ms or more after the previous view's `seen`, and one interval or more after the view before, isn't a burst (points 20 and 22, and Consequences); the first snapshot of a topic after a bus restart reads the retained log, whichever watch asks for it (point 45); what an `Error`'s `cause` holds is frozen when the value reaches it some other way (point 40). Corrected the same day (#729): point 40 still said the walk stops at values already frozen, and the code did, so a frozen `Map` or `Set` wasn't entered and what it held stayed unfrozen, which the eighth amendment's walk into their entries didn't intend; the walk and point 40 now stop only at plain objects and arrays already frozen. Consequences gains the isolate worker's size. Each changed point carries a dated note with its earlier wording. The maintainer didn't review these changes on their own: an independent review checked them, under the maintainer's approval of 2026-12-16 to finish M8 Watchers W2 that way.
- **Date:** 2026-11-25
- **Plan:** [M8 Watchers](../plans/m8-watchers.md). W1 ships in `0.2.0` as `@experimental`; W2 and W3 come in `0.3.0` and `0.4.0` ([releases](../plans/roadmap.md#releases)).
- **Touches:** [ADR 0001](0001-one-worker-per-isolate.md) (suspension and wake; W2), [ADR 0005](0005-bus-topology-message-channels.md) (what travels on the bus port), [ADR 0007](0007-bus-worker-supervision.md) (reattach after a bus restart), [ADR 0012](0012-isolates-built-apart.md) (the seam only grows; which host runs which isolate), [ADR 0016](0016-fewer-messages-per-record.md) (the committer, which carries `seen`), [ADR 0017](0017-opt-in-balancer.md) (busy time billed per pool member; W2), [ADR 0020](0020-inspection-feed.md) (new rows in the feed).

## Context

A subscription is a stream. The bus delivers every record, in order, and the reader commits what it settled. That's what a consumer that builds state, keeps history, sums or counts needs. It costs a `deliver` per record per subscriber, plus a share of one `commits` per port per commit interval (ADR 0016), plus credit and backlog when the reader falls behind.

Most widgets don't need a stream. They show the current value. `useTopic` in the React and Preact adapters already returns only the newest value, whatever its key: in a burst, React draws only the newest. So a component sees the same thing with a stream or a watcher. The difference is cost. With `useTopic` every record still crosses to the isolate and is committed, including the ones no render ever shows, and there is one value for the whole topic rather than one per key. On markets, where ticks arrive faster than a widget paints, that's most of them.

What such a reader needs is the current value per key, and only as often as it can use it.

The forces:

- **Publishers, contracts, grants and existing subscribers must not change.** A watcher is a reader. It adds nothing to how records are written or kept.
- **The seam only grows** (ADR 0012), and anything added to it ships in a minor (ADR 0019). New API starts `@experimental`.
- **Retention already decides what the log holds.** A reader that holds less than the log shouldn't hold more than it either.
- **Slow topics must not cost more.** Plant has topics with one record a second. A scheme that adds a message per value there is a regression.
- **Appends must not cost more.** The bus worker's append path carries every publisher; a watcher shouldn't slow it.
- **The bus restarts** (ADR 0007), and isolates suspend and wake (ADR 0001). A reader has to come back to the right values after both.

## Decision

### Semantics

1. **A watcher gets the current value per key, never the stream.** On attach it gets a snapshot: the newest retained record's value for each key it watches. After that it gets the keys that changed. When several values arrive for one key between two views, only the newest is sent. A component sees what it would see with `useTopic`; what a watcher drops is every value in between, so **code that needs every value (a sparkline's history, a sum, a count) must keep a subscription**.

   Rules: `watch.current-value`

2. **`useTopic` doesn't change** (Q1). It stays a stream, with the same options and the same result. W1 adds `useWatch` beside it. There is no break in `0.2.0` and no codemod. Whether `useTopic` moves onto a watcher is decided when watchers go stable.

   Rules: `watch.use-topic-unchanged`

3. **Values are per key** (Q2). Records with no key share one key, `null` (Q13). On a topic without keys, that one key is the newest value, which is what `useTopic` gives today.

   Rules: `watch.null-key`

4. **A key clears when retention removes its newest record** (Q3). On a `last-n` or `time` topic, a key whose newest record ages out disappears from the view. On a compacted topic a key's newest record is never removed, so it stays. This keeps one property exact: **on a quiet bus, a watcher holds the same value per key as a stream reader that started from `earliest` ends up with**, for the keys it watches. The bus has no way to delete a key from a compacted topic today. If one is added, it clears the key the same way (Q18).

   Rules: `watch.key-clears`

5. **A key's version is its record's offset** (Q14). The bus sends it with each value. Apps don't see it; the client uses it to reattach (point 20).

   Rules: (bears on) `watch.version-pointers`

6. **Values go through the same codec and checks as a `deliver`** (Q14). They aren't frozen, since freezing costs time on every value. The TSDoc says to treat them as read-only. *(Amended 2026-12-07, W2: in a pool, members share one realm, so a value the pool's hub hands out is frozen once, when the hub applies it (point 40). With the kernel's `dev: true`, watched values are frozen in every placement, so a mutation throws in dev wherever the isolate runs. In an own worker and on the host outside dev they stay unfrozen.)*

   Rules: `watch.values-not-frozen`

### The API

7. **`ctx.bus.watch(topic, onView, opts?)`** in `@isoloop/runtime` (Q2, Q12):
   - `onView(view, changed)`: `view` is the whole `ReadonlyMap<string | null, Out>`, `changed` a `ReadonlySet<string | null>` of the keys added, updated or cleared in this view.
   - `opts.keys?: readonly (string | null)[]` watches only those keys. Without it, every key the topic retains is in the view.
   - It returns `unwatch()`, the same shape `subscribe` returns.
   - There is no `from`, no `group`, no `onGap` and no commit. A watcher starts from the snapshot, never joins a consumer group and has nothing to commit.

   Rules: `watch.bus-watch`

8. **`useWatch` in `@isoloop/react` and `@isoloop/preact`** (Q2): `useWatch(topic)` returns the map; `useWatch(topic, { key })` returns that key's value or `undefined`. `{ key: null }` reads the value of records with no key. Both read through the same external store as `useTopic`, so concurrent renders never tear. *(Amended 2026-11-27: components on one topic and one key, or all with no key, share one watch entry with a ref count, so a component that mounts later renders the entry's current view at once, with no empty frame. Different keys are separate entries, which the client joins into one bus watch (point 11). Before the first view, `useWatch(topic)` returns an empty map, not `undefined`. A render that never commits sends no `seen`; React keeps a suspended tree, so its view stays unsettled, and Preact unmounts it, so its watch ends and starts again from a snapshot.)*

   Rules: `watch.use-watch`, `watch.use-watch-shared`

9. **The names say it** (Q15, Q24, Q28):
   - The first line of the TSDoc of `bus.watch` and `useWatch` is: *a watcher skips values; use `useTopic` or `subscribe` to get every record.*
   - The guide page opens with: *Need history, sums or counts? Use `subscribe`*, with a sparkline as the example, then a table: show the latest value → `useWatch`; react to every record → `subscribe`; one topic in one component → either.
   - `useTopic`'s TSDoc links the table.

   Rules: `watch.skips-values-docs`

10. **A watch needs the subscribe grant for its topic** (Q7). There is no new grant. A refused watch fails the way a refused `subscribe` does.

    Rules: `watch.subscribe-grant`

11. **An isolate may have any number of watches on one topic** (Q7). The client runs them over one bus watch per topic per port: the union of their keys, or every key when any of them is unfiltered. Each watch's `onView` gets only its own keys. So two components calling `useWatch` on one topic both get values, which is what #410 asks of `useTopic`. A watch and a subscription on the same topic are independent of each other (Q23). *(Amended 2026-12-07, W2: in a pool, the members' watches run over one bus watch per topic per worker, on the worker's hub connection, with the union of the members' keys (point 35). An own worker and the host keep one per topic per port.)*

    Rules: `watch.many-watches`

12. **Dev mode warns about wide watches** (Q26). With the kernel's `dev: true`, the bus warns once in the console when an unfiltered watch holds more than 1,000 keys, and suggests `keys`, as it warns about a replaced subscription today. *(Amended 2026-12-07, W2: for a pool's hub, the warning names the members whose watch is unfiltered, which each `join` says (point 36), not the hub.)*

    Rules: `watch.wide-watch-warning`

### On the bus port

13. **Three new messages and an addition to `commits`** (Q4, Q6, Q11), all on the existing bus port:
    - `watch { topic, keys?, have? }`, isolate → bus. `keys` is the union from point 11. `have` lists `[key, version]` for the keys the client already holds. A second `watch` on a topic replaces the first, so the client sends one when its union of keys changes. *(Amended 2026-11-27: before sending a new `watch` on a topic, the client drops any `seen` for that topic it hasn't sent yet. `vseq` starts again at 1 with the new watch, so a late `seen` from the old one could otherwise confirm the wrong view. The bus also ignores a `seen` above the last `vseq` it sent.)* *(Amended again 2026-11-27: views of a replaced watch may still be on their way when the new one is sent, with numbers the new watch will reuse. The client counts the `watch` messages whose first view hasn't come yet; a view that arrives while that count is above zero belongs to a replaced watch, so its values are applied but it never gets a `seen`. This holds because the port delivers in order and the bus answers every `watch` with a first view, even an empty one. A refused `watch` leaves the count.)*
    - `view { topic, vseq, values, cleared? }`, bus → isolate. `values` is `{ key, version, value }[]` for the keys that changed, `cleared` the keys that were removed. `vseq` counts views to this watch on this connection, from 1 at each `watch`. *(Amended 2026-11-27: `view` also carries `more?: true` on every part of a snapshot but the last, point 18. A view without `more` is complete, so the views after the snapshot, which are one part each, never carry it.)*
    - `unwatch { topic }`, isolate → bus.
    - `commits` gains `seen?: { topic, vseq }[]`: the highest view settled per watch.

    `PROTOCOL` stays `{ v: 1, min: 1 }`: the bus port's two ends come from one build (ADR 0016, point 6), and the additions are new message types and an optional field. *(Amended 2026-12-07, W2: a pool's hub connection adds `join` and `leave`, and a member's `attach` on the control port gains its pool and a token (points 35 and 36). The rest of this point holds on the hub's port as on any other: `watch`, `view`, `seen` and `unwatch` travel on one port, so counting unanswered `watch` messages still tells a replaced watch's views apart.)*

    Rules: `watch.wire-messages`, `watch.new-watch-drops-seen`, `watch.replaced-watch-views`, `watch.pool-join-token`

### In the bus worker

14. **No work on append** (Q27). An append doesn't touch any watch's state. When a record lands on a watched topic, the bus only notes that the topic has news for the watches that have no view in flight. *(Amended 2026-12-07, W2: one exception, on topics where a suspended isolate's watch has `keys`. An append there does one lookup of the record's key in the topic's index of keyed sleepers, to wake only the isolates that watch that key (point 46). Topics without keyed sleepers do no extra work.)*

    Rules: `watch.no-work-on-append`

15. **A view is built when it's sent** (Q27), by reading the log from the watch's last sent offset to the tail and keeping the newest record per key it watches. Values that arrived while a view was in flight are in that range, so newest wins with nothing merged by hand.

    Rules: `watch.view-built-when-sent`

16. **The bus keeps, per watch, the version it last sent for each key** (Q26, Q30). These point at retained records in the log; no value is copied. They're what makes clears and reattach work:
    - **Clears.** The retained records of a `last-n` or `time` topic are one range, from the oldest retained offset to the tail. A key whose last sent version is below the oldest retained offset, with no newer record in the range read, is cleared in the next view. For a `time` topic, whose retention pass runs once a second with or without appends, the pass marks the watches whose oldest sent version fell out of the range, so a clear goes out without a new record. This costs memory per watch per key, bounded by `keys` and shown in devtools.
    - **Snapshot.** On the first watch of a topic, the bus reads the whole retained log once, newest per key, into a map that points at records the same way. Later watches of the topic within the grace (point 19) read their snapshot from it. That map exists only for snapshots: views never update it. *(Amended 2026-12-07, W2: each later snapshot first catches the map up, by reading from where it was last brought up to date to the tail, so it is never read in full again while it's kept (point 45). In W1 a later snapshot reads from the map's build offset to the tail every time, so a remount on a long-watched topic reads everything since the first watch. Views still never update it.)*

    Rules: `watch.version-pointers`
    Rules: (bears on) `watch.key-clears`

17. **At most one view is in flight per watch** (Q4). After sending a view, the bus sends the next only once it has the `seen` for it. So a watcher never gets values faster than it uses them.

    Rules: `watch.one-view-in-flight`

18. **The snapshot isn't paced** (Q20). The first view after a `watch` carries every key the watcher asked for, split into views of at most 512 values each, sent back to back; only the last one waits for `seen`. The client calls `onView` once, after the last part. *(Amended 2026-11-27: the last part is the one without `more`, point 13, so a snapshot of exactly 512 × n values needs no empty part and the client never counts to 512.)*

    Rules: `watch.snapshot-parts`

19. **The snapshot map is dropped 5 s after the last watch of the topic leaves,** so a remount or a reattach within that time doesn't read the log again. *(Amended 2026-12-07, W2: it is also kept past the grace while any suspended isolate, visual or headless, had a watch on the topic when it was suspended (point 45).)*

    Rules: `watch.snapshot-grace`

20. **The constants are fixed, not settings** (Q4): one view in flight, 512 values per view part, 5 s of grace, 1,000 keys for the dev warning. *(Amended 2026-12-07, W2: two more, the 100 ms a pool's hub waits for a member to settle a view (point 39) and the 5 s before the hub's union shrinks after a member leaves (point 38).)* *(Amended 2026-12-16: one more, the 16 ms after a view's `seen` (or one commit interval, if that is shorter) before which the next view counts as a burst (point 22).)* *(Clarified 2026-12-16: "before which" was "within which", which left open whether a view exactly 16 ms after the `seen` is a burst. It isn't.)* They're internal. A `KernelConfig.bus` setting comes later only if a measurement asks for one.

    Rules: `watch.fixed-constants`

### When `seen` is sent

21. **A view is settled when its consumer is done with it** (Q5, Q19). For `bus.watch`, that's when `onView` returns, or when its promise settles. For `useWatch`, it's after React or Preact commits the render, in a layout effect. A view that several local watches share is settled when all of them are. *(Amended 2026-11-29: for `useWatch`, the view is settled on the next animation frame after every reader has committed it, or 16 ms later on a thread with no frame clock, not in the layout effect itself. A render commits in a microtask, so settling there let a burst reach the component at about one view per record, faster than any frame shows them: 300 records over about 23 frames reached the component as 240 to 277 views, and with every isolate in one worker that took the thread from the others (web#352). A reader leaving still settles at once. While the page is hidden its frames stop, so its views wait there, and the newest values come when it's shown again.)* *(Amended 2026-12-07, W2: within one isolate this is unchanged. Across the members of a pool sharing a hub, a view is settled once each member it called has settled it, or after 100 ms for a member that hasn't; that member is skipped and gets one view with every key that changed meanwhile when it's done (point 39).)*

    Rules: `watch.settled`

22. **Then the burst rule** (Q11, Q25):
    - **A view that arrived less than one commit interval after the previous one** gets its `seen` sent at once, once settled. That's a burst: `useWatch` then gets about one view per frame, at the paint rate; `bus.watch` one per settled `onView`. *(Amended 2026-11-29: the frame pacing comes from point 21's settle, so the burst rule itself is unchanged. `ctx.bus.watch` and `kernel.watch` keep one view per settled `onView`: their caller decides how long a view takes.)* *(Amended 2026-12-16: a view that arrives less than one frame, 16 ms (or less than one commit interval, if that is shorter), after the previous view's `seen` went out is a burst too. Without it, a burst could get stuck. A view that isn't a burst waits up to one interval for its `seen`, and the bus sends the next view only after that `seen` (point 17), so the next view comes at least one interval later, isn't a burst either, and so on to the end of the burst: about 10 views a second at the default 100 ms. A burst got stuck whenever its second view arrived 100 ms or more after the first. On a port that only watches it got stuck every time, so "from the third on" below didn't hold there. With the change, a view the bus had waiting follows the `seen` closely and counts as a burst. A view that arrives 16 ms or more after the `seen`, because the topic went quiet or because the bus worker or the watcher's thread was slow, and one interval or more after the view before, isn't one: it waits up to one interval, and a watcher that is always that slow stays at one view per interval. Slower devices and loaded threads weren't measured. Measured 2026-12-16 on `main` at 3e4cb2f, on a 32-thread development machine, in the browser tests (Chromium, a burst of 300 records over about 355 ms after 500 ms of quiet, 5 runs each): a watch whose `onView` returns at once got 5 views before the change and 216 to 219 after it, in an own worker, on the host and in a pool of two headless members; one whose `onView` settles on the next frame got 5 before and 19 to 20 after. On #629's branch at 841eb3b, where a pool's members watch through its hub, it was the same: 5 views in every case before the change, and after it 215 to 221, or 18 to 19 on the next frame.)* *(Clarified 2026-12-16: this amendment first said "within one frame … of" the `seen` and "more than 16 ms after" it, which left a view exactly 16 ms after the `seen` in neither. The code counts a view as a burst only when it arrives less than 16 ms after; one 16 ms after is not a burst. It also left out that such a view still counts as a burst when it arrives less than one interval after the view before. A view that is also one interval or more after the view before waits, as does the first view on a port or after a reattach.)*
    - **Any other view** gets its `seen` in the next `commits` the client sends, at most one per port per `commitIntervalMs` (ADR 0016, point 8). That's a slow topic: a view costs one message, as a `deliver` does, and `seen` rides on a `commits` the port sends anyway. *(Amended 2026-11-27: a port with watches and no subscriptions has nothing to commit, so no `commits` would go out and the watch would stall after its first view. If no `commits` goes out within one interval, the client sends the `seen` on a `commits` of its own.)*

    The one wait left: the second value after a quiet spell can wait up to one commit interval (100 ms by default) behind the first view's `seen`. From the third on, the burst rule applies.

    Rules: `watch.burst-rule`, `watch.burst-after-seen`

### Restart and wake

23. **After a bus restart, the client sends `watch` again with `have`** (Q6). The new bus sends only the keys whose version differs from `have`, and clears those it no longer has. A persistent topic comes back from disk, so usually little changes. A memory topic lost in the restart resets the view to empty: the client clears its values and calls `onView` with every key in `changed`, as `onReset` does for a subscription. The bus doesn't send `reset` for a watch; an empty snapshot is the reset (Q22). *(Amended 2026-11-27: a memory topic's offsets start again from 0 on the new bus, so a version in `have` may name a different record. The new bus therefore ignores `have` for a memory topic: it sends every key it holds as a full snapshot and clears the rest, which is the reset above. The bus decides, since only it knows what it lost.)* *(Amended 2026-12-07, W2: a pool's hub sends every member's `join` again before its `watch` with `have` (point 44).)*

    Rules: `watch.reattach-have`

24. **A woken isolate watches from scratch** (Q21). Waking starts a new worker (ADR 0001), so the client holds nothing and sends `watch` with no `have`; it gets a full snapshot. A watch counts towards waking a suspended headless isolate the way a subscription does: a changed key on a watched topic wakes it, and a view counts as delivered for the idle rule. Waking from a snapshot without replay is W2. *(Amended 2026-12-07, W2: the woken client still holds nothing and gets a full snapshot, but the bus builds it from the topic's kept snapshot map, caught up from where it was last brought up to date, not from the whole retained log (point 45). A watch with `keys` wakes its isolate only for those keys (point 46). In a pool, each member sleeps under its own id, and any member's wake wakes the pool, as ADR 0001 says (point 42).)*

    Rules: `watch.wake-from-scratch`

### Inspection

25. **The inspection feed gains watcher rows** (Q10, Q24), an addition to ADR 0020 under its decision 7 (the format only grows), with the existing `inspect` grant. Per topic, `BusMetrics` gains: the number of watches, the number of live keys, the transport (`'messages'` until W3), and the records appended and values delivered to watchers that the conflation ratio is computed from. The devtools panel shows the ratio in plain words: "showed 1 of every 40 values". *(Amended 2026-11-27: the figures are totals since the bus worker started, and a topic keeps its row after its last watch leaves. `records` counts every record on the topic once per watch, keyed or not, so the ratio reads "showed 1 of every 40 records on the topic". It's worked out when the metrics are read, from each watch's start offset to the tail, plus a total kept for ended watches, so appends still do no work (point 14). The figures sit in an optional `watch` field on the topic row, present once the topic has had a watch, and the devtools show them in a table under Topics.)* *(Amended 2026-12-07, W2: a pool's hub is one watch for `records` and `values`, so the ratio shows what reached the worker. The number of member watches is a figure of its own, and each topic row gains the snapshot map kept for suspended isolates, with its key count (point 48).)*

    Rules: `watch.metrics-rows`

### Older hosts

26. **No emulation of `bus.watch` over `subscribe` on an older host** (Q29). ADR 0012 already settles that case, and it stays unchanged:
    - `defineIsolate`, in the runtime and in every adapter, stamps an isolate with the `major.minor` it was built with. An isolate built with `0.2.0` is `requires: '0.2'`, and a `0.1.x` host fails it at start with `runtime-too-old`, naming both versions (ADR 0012, points 3 and 4). It never reaches `bus.watch`.
    - `ctx.bus` is the bus client the bootstrap creates, and the bootstrap ships with the host (ADR 0016, point 6). An emulation would have to live in the adapter's `useWatch` and could never detect a missing `watch`, so it would never run.

    Rules: `watch.needs-new-host`

### Not in this ADR

27. **`kernel.watch` on the host** (Q8) waits for a use case. The host has `kernel.subscribe`, and the devtools panel is an isolate. *(Amended 2026-11-26: the use case is the M9 shop, whose header on the main thread shows the cart count from the `cart` topic. `kernel.watch` ships in W1, and is described under "The host's watch" below.)*

    Rules: (bears on) `watch.kernel-watch`

28. **W2, pools and wake:** one watch per pool worker, with values handed to its members read-only, and waking from a snapshot. In W1 each pool member watches on its own. W2 is grilled before `0.3.0`. *(Amended 2026-12-07: grilled; W2 is points 35 to 48, under "Pools and wake" below.)*

    Rules: `watch.w2-pools-wake`

29. **W3, shared slots** (Q9): one `SharedArrayBuffer` per topic written by the bus worker under a sequence lock, with a message fallback when the page isn't cross-origin isolated. How slots are sized, declared per topic in the contract or sized by the bus, is decided in an amendment to this ADR before W3.

    Rules: `watch.w3-shared-slots`

### The host's watch (amended 2026-11-26)

30. **`kernel.watch(topic, onView, opts?)`** in `@isoloop/host`, `@experimental` with the rest of W1:
    - The same signature as `ctx.bus.watch` (point 7): `onView(view, changed)`, `opts.keys`, and `unwatch()` returned. No `from`, `group` or `onGap`.
    - It sits beside `kernel.subscribe`, as `ctx.bus.watch` sits beside `ctx.bus.subscribe`. It throws without contracts, as `kernel.subscribe` does.
    - The host needs no grant, as for `kernel.subscribe`.

    Rules: `watch.kernel-watch`

31. **It runs as a host connection to the bus,** as `kernel.subscribe` does. The host's watches on one topic share one bus watch, with the union of their keys, as an isolate's do (point 11). Everything in the bus worker (points 13 to 20) is unchanged: the bus doesn't tell a host watch from an isolate's.

    Rules: `watch.host-shares`

32. **A host view is settled when `onView` returns,** or when its promise settles (point 21). There's no adapter on the host, so no layout effect. The burst rule (point 22) applies on the host connection's committer.

    Rules: `watch.kernel-watch`

33. **After a bus restart,** the host connection sends `watch` again with `have`, as an isolate's client does (point 23), and a lost memory topic resets the view to empty. The host never suspends, so point 24 doesn't apply.

    Rules: `watch.reattach-have`

34. **Devtools count host watches** in the per-topic watcher rows (point 25), with an isolate's. *(Amended 2026-11-27: the bus can't tell a host connection's watch from an isolate's, so host watches are counted in the same rows with no label of their own. The host and the isolate client run the same watch code, kept `@internal` in `@isoloop/protocol` next to the committer, so the rules of points 13 to 23 hold on both without a copy. The host connection has no subscriptions, so its `seen` goes on a `commits` of its own, as point 22's amendment says.)* *(Amended 2026-12-07, W2: the watch code moves to its own `@internal` entry, `@isoloop/protocol/watches`, with a small helper for a watch-only connection (call ids and the `seen` timer) that the host's connection and a pool's hub both use. The host loads the entry on the first `kernel.watch` (point 47).)*

    Rules: `watch.host-shares`

### Pools and wake (amended 2026-12-07)

W2, grilled 2026-12-07 (Q1–Q24, yes to all). In W1 every member of a pool has its own bus port (the loader posts each member's `init` with its own `busPort`), and the members share the worker's realm, which is why the pool freezes the built-ins. So N members watching one topic cost N bus watches, N views and N decodes. Waking was the other cost: a suspended isolate's watches are dropped at `detach`, and once the 5 s grace has passed, as it has after any suspension longer than that, the woken isolate's snapshot reads the whole retained log again.

35. **One hub connection per pool worker** (Q1, Q13, Q19). Each pool worker gets a bus connection of its own for watches, apart from its members' ports, and runs one instance of the shared watch code on it. Members' `ctx.bus.watch` calls are local watches of that instance, which runs one bus watch per topic with the union of the members' keys and hands each member only its own keys (point 11).
    - The host opens the hub's port when the pool's worker starts, whether or not a member ever watches, and sends it in a message of its own, not in `init`.
    - `watch`, `view`, `seen` and `unwatch` stay on that one port, so points 13, 17 and 23 hold for the hub as for any connection.
    - The controller treats the hub's connection the way it treats the host's watch connection: a bus restart doesn't ask the kernel to reattach it by isolate id (point 44). The devtools list it among the ports as the pool's hub.
    - Own workers and the host don't change: they have no hub.

    Rules: `watch.pool-hub`, `watch.w2-pools-wake`
36. **Members name their pool, and each instance has a token** (Q10, Q17). A member's `attach`, on the control port, names its pool and carries a token for this instance of the member, which the member also gets. On the hub's port:
    - `join { member, token, topic, keys? }` says a member watches a topic, with its keys or all of them;
    - `leave { member, token, topic }` says it stopped.

    The hub sends a `join` for every member's watch, even when the union doesn't change, and `watch` still carries only the union. The token is there because a member restarted under the same name can start while the old instance is still shutting down: with names alone, the old instance's late `leave` would remove the new one's join. The member's `attach` and its `join` travel on different ports, so either can arrive first. The bus holds a `join` whose member it hasn't attached yet and applies it at the `attach` with the same token. A held join is dropped if the member is detached, and a join for an instance already detached is ignored. A member is attached before its pool's worker exists, so the bus accepts a pool it hasn't seen yet.

    Rules: `watch.pool-join-token`
37. **The bus checks each member's grant at its `join`** (Q10, Q22, point 10). The hub serves a member from its values only after the bus accepts the join. A refused join fails with `forbidden` on that member's `onError`, its local watch is removed, and the other members carry on. Members share a realm and their pool's grants, so this check doesn't add containment; it keeps `forbidden` and the per-member counts working as they do for an isolate in its own worker.

    Rules: `watch.pool-member-grant`
38. **Joining and leaving** (Q10, Q18).
    - **A join whose keys the hub already watches,** or any join while the hub watches every key, is served from the hub's values as soon as the bus accepts it. No new bus watch is sent, and the other members see nothing.
    - **A join with new keys** makes the hub send a new `watch` with `have` for every key it holds, so the bus sends only the keys whose version differs. `vseq` starts again at 1, as point 13 says. The other members' `onView` isn't called unless their own keys changed.
    - **After a member leaves,** the union shrinks 5 s later (point 20), so a member moved by the balancer or quickly restarted doesn't make the hub watch, drop and watch the same keys again. While a view touches only keys no member reads, its `seen` goes with the next `commits` (point 22's slow case), not at once, so those 5 s don't run at the record rate.
    - **The bus ends the hub's watch on a topic** when the last member watching it has left, so no views flow to a hub with no member granted to read them.

    Rules: `watch.pool-join-leave`
39. **A slow member doesn't hold back the others** (Q11). The hub waits for each member a view called, at most 100 ms (point 20). A member that hasn't settled the view by then is skipped: the view is settled without it, and when the member is done it gets one view with every key that changed meanwhile. A member that throws is reported to its own `onError`, as point 21 says, and one shut down mid-view counts as settled at once.

    The case this is for is a hidden page. A visual member's `useWatch` settles on the next animation frame, and a hidden page has none, so without the deadline a headless member sharing the topic would stall until the page is shown again. With it, the headless member gets about 10 views a second. *(Amended 2026-12-16: this figure is replaced. The headless member gets one view per settled `onView`, as point 22 says. The "about 10 views a second" was the stuck burst that point 22's 2026-12-16 amendment fixes, not the deadline. Measured 2026-12-16 on #629's branch at 841eb3b, in Chromium on the same development machine, with a member whose `onView` never settles, standing in for a visual member on a hidden page, beside a headless member whose `onView` returns at once: the headless member got 5 views in a burst of 300 records over about 355 ms, the same as with no stuck member beside it, and 216 in every run after the fix. The member that never settles is skipped at once from its second view on, since it's still busy, so the 100 ms is paid once, not per view. A page that was actually hidden wasn't tested.)* Within one member the watches still settle together, as point 21 says. An own worker and the host are one member, so nothing changes for them.

    Rules: `watch.pool-deadline`, `watch.burst-after-seen`
40. **What the hub hands out is frozen** (Q2, Q12, Q23). The hub freezes each value once, deeply, when it applies a view, so a member that joins later gets frozen values with no extra pass, and a mutation throws whichever member makes it. The walk stops at plain objects and arrays already frozen and enters each `Map` or `Set` once, a frozen one too, which together handle cycles. Only plain objects and arrays are frozen. What that leaves is a documented gap, in the guide and the TSDoc, with no copy made:
    - typed arrays and `DataView` (`ArrayBuffer.isView`) are skipped, since `Object.freeze` throws on a typed array that isn't empty;
    - a `Map` or a `Set` is walked: its keys, values and members are frozen, but the `Map` or `Set` itself isn't, so `set`, `add`, `delete` and `clear` still change it;
    - any other object is left as it is and can still change: an `ArrayBuffer` through a view on it, a `Date` through its setters, and a platform object such as `ImageData` or `DOMRect` through its own properties;
    - a `RegExp` is not frozen, since `exec` on a frozen `g` or `y` regex throws;
    - `Error` is not frozen and not walked, so what its `cause` holds is frozen only if the value also reaches it through a plain object, an array, a `Map` or a `Set`.

    `Blob` and `File` can't be changed anyway. *(Amended 2026-12-16: the walk now goes into a `Map`'s keys and values and a `Set`'s members, where before it skipped a `Map` or `Set` whole, so a `Map` of objects, a natural shape for keyed state, could be changed by one member under another. A `Map` or `Set` isn't frozen, so the walk also remembers the ones it has entered, and a cycle through one ends there. Before, this list said that `ArrayBuffer`, `Map`, `Set` and `Date` "can be frozen as objects but still change through their methods"; the code never froze them, and they stay unfrozen, so `Object.isFrozen` never says yes about a `Map`, `Set`, `Date` or `ArrayBuffer` that can still change. `RegExp` and `Error` weren't named before; the walk skipped them already.)* *(Corrected 2026-12-16: this point said the walk stops at "values already frozen", and the code did, so a `Map` or `Set` that was frozen, or empty and made not extensible, which counts as frozen, wasn't entered, and what it held stayed unfrozen, which the amendment above didn't intend. The walk now stops only at plain objects and arrays already frozen. Clarified the same day: the point said an `Error`'s `cause` isn't frozen; what the `cause` holds is frozen when the value also reaches it some other way, as the code already did.)* With the kernel's `dev: true`, the client freezes watched values the same way in an own worker and on the host (point 6). The freezing code is passed into the shared watch code, not imported by it, so the host's lazy entry (point 47) doesn't carry it outside dev.

    Rules: `watch.pool-values-frozen`, `watch.dev-values-frozen`
    Rules: (bears on) `watch.values-not-frozen`
41. **Busy time and the idle rule stay per member** (Q8, Q9; ADR 0017, ADR 0001). Each member's `onView` runs in that member's frame and is billed to it. The hub's own work on a view, applying it and freezing its values, runs as soon as the view arrives and is split equally among the members whose keys it changed, the way a frame shared by several roots is split today. A view counts as a delivery for the idle rule only for the members whose `onView` it called, so a member whose keys didn't change can still be suspended. The shared watch code knows nothing of busy time; the runtime passes it the billing hooks.

    Rules: `watch.pool-busy-idle`
42. **A member that stops or sleeps** (Q18, Q19, Q20). The hub drops a member's local watches once its life ends, after its shutdown handlers settle, since those may still read values, whether or not it called `unwatch`.
    - **Stopped, restarted or moved:** the hub sends `leave` for each topic it watched.
    - **Suspended:** the hub sends no `leave`, so the member's joins are still on the bus when the kernel detaches it. Each member says `bye` and is detached before the pool's worker ends, and that `detach` with `wake` turns the member's joins into sleeper entries under its own isolate id, as an own worker's watches are today. The kernel's wake handler needs no change, and visual members still wake only when shown (ADR 0001).
    - **The hub's own detach,** when the loader ends the pool after its last member or after a crash, is plain: no `wake`. A pool that starts again gets a new hub connection.

    Rules: `watch.pool-member-suspend`
43. **Errors go to the member they belong to** (Q22). A refused `join`, an unknown topic and a member's `onView` throwing go to that member's `onError`. An error for the hub's connection as a whole goes to every member with a watch; in practice that only happens when the bus is down.

    Rules: `watch.pool-member-errors`
44. **After a bus restart** (Q15, Q19), the new bus has lost the hub's members. The hub's connection is rebound for the pool as a whole, since reattach today goes by isolate id, and the hub sends every member's `join` again before each `watch` with `have`. A lost memory topic resets every member's view to empty (point 23).

    Rules: `watch.pool-reattach`
45. **Waking from a snapshot without reading the log again** (Q3). A topic's snapshot map (point 16) is caught up each time a snapshot uses it, from where it was last brought up to date to the tail. It's kept past the 5 s grace while any suspended isolate had a watch on the topic when it was suspended. The host says so at `detach`, for visual isolates too, which in W1 leave nothing on the bus. A woken isolate's snapshot then costs the topic's keys plus the records since the map was last brought up to date, never more than the retained log, and it doesn't grow with the log's length. Keys whose newest record retention removed are cleared as point 4 says. A bus restart starts with no map, so the first snapshot of a topic after one, a wake's or any other watch's, still reads the retained log once. *(Clarified 2026-12-16: this said "the first wake after one"; any watch's snapshot builds the map.)* The kept maps show in devtools (point 48).

    Rules: `watch.snapshot-map-kept`
    Rules: (bears on) `watch.wake-from-scratch`
46. **A keyed sleeper wakes only for its keys** (Q4, Q20). Each topic with suspended isolates whose watch has `keys` keeps one `Map<key, Set<isolateId>>`, so an append there does one lookup whatever the number of sleepers (point 14), and the bus's wake is told the record's key. A sleeper without `keys` wakes on any record, as today. A record removed by retention still wakes no one. In a pool the saving is per pool, since any member's wake wakes all of it.

    Rules: `watch.keyed-wake`
47. **The host loads its watch code when it first watches** (Q5, Q21, Q23). The watch code moves to an `@internal` entry of its own, `@isoloop/protocol/watches`, since bundlers keep a module whole and the package has a single entry today. The entry holds the shared watch rules, the grouping by member (points 38 and 39), and a helper for a watch-only connection (call ids and the `seen` timer, point 22) that the host's connection and a pool's hub both use. `kernel.watch` loads it with `import()` the first time it's called:
    - it still returns `unwatch()` at once, and watches made while the entry loads wait in a queue;
    - if the import fails, the kernel reports it, and the next `kernel.watch` tries again and serves the queued watches too;
    - it still throws at once without contracts.

    A bundle guard builds a small app with Vite, with and without `kernel.watch`, and checks that the one without carries none of the watch code. The entry is same-origin, so the hosting guide's `script-src 'self'` covers it.

    Rules: `watch.host-lazy`
48. **The devtools rows for pools** (Q14, Q16). `records` and `values` count a pool's hub as one watch, so "showed 1 of every N" reflects what reached the worker. The number of member watches is a figure of its own. Each topic row shows the snapshot map kept for suspended isolates, with its key count. The dev warning about wide watches names the members whose watch is unfiltered (point 12).

    Rules: `watch.pool-metrics`

## Consequences

**Good:**

- A widget that shows state gets the current values and nothing it can't use: in a burst, about one view per frame, whatever the record rate.
- A slow topic costs a watcher the same number of messages as a subscription: one `view` against one `deliver`, with `seen` riding on a `commits` the port sends anyway.
- Appends cost the same with or without watchers.
- Several components can read one topic, which `useTopic` doesn't allow.
- *(Amended 2026-12-07, W2.)* In a pool, members watching one topic cost one bus watch, one view and one decode per change, not one per member (point 35).
- *(Amended 2026-12-07, W2.)* Waking a watching isolate costs its topics' keys and the records since their maps were last brought up to date, not a read of the whole retained log (point 45). A sleeper with `keys` wakes only for them (point 46).
- *(Amended 2026-12-07, W2.)* A page that never calls `kernel.watch` doesn't carry the watch code (point 47).
- Nothing changes for publishers, contracts, grants or subscriptions, and there's no break to migrate.
- The equivalence property (point 4) gives one exact test for every scenario: a watcher on a quiet bus must hold what a replay ends with.

**Costs, each with what limits it:**

- **Code that needs every value can pick a watcher by mistake.** A component sees the latest either way; a sparkline's history, a sum or a count silently loses the values in between, with no error. *Limited by* the guide's first sentence and its table (point 9), the first line of the TSDoc, and the devtools ratio in plain words (point 25), which makes skipping visible.
- **The second value after a quiet spell can wait up to one commit interval** (100 ms by default). *Limited by* the burst rule (point 22): from the third value on, `seen` goes at once and views follow the paint rate.
- **Bursts cost more views than W1's figures show** (amended 2026-12-16, point 22; clarified 2026-12-16). A burst that got stuck at about 10 views a second now gets one view per settled `onView`, or per frame for `useWatch`: more work in the isolate and more messages on its port, and more patches for a visual isolate. The figures published for W1 were measured before the change. *Limited by* one view in flight (point 17) and point 21's settle, so a watcher still never gets views faster than it uses them, and by a quiet topic keeping its `seen` on the commits. The change has a limit of its own: a view that arrives 16 ms or more after the previous `seen`, on a slow bus worker or a loaded thread, and one interval or more after the view before, still waits up to one interval, so a watcher that is always that slow stays at one view per interval. Slower devices and loaded threads weren't measured.
- **An unfiltered watch on a wide topic holds an entry for every retained key,** as version pointers in the bus worker and as values in the isolate. *Limited by* retention, which bounds it; pointers rather than copies in the bus worker (point 16); the `keys` filter; the dev warning past 1,000 keys (point 12); and the live key count in devtools.
- **Building a view reads the log** from the last sent offset to the tail. That's the same records an append would have touched, read once per view instead of once per record, so a burst costs one read of its records. The first watch of a topic reads the whole retained log once. *Limited by* the 5 s grace (point 19), which keeps that snapshot for remounts and reattaches.
- **Two ways to read a topic** means a choice to explain. *Limited by* the guide's table (point 9), linked from `useTopic`.
- **Every host page grows** (amended 2026-11-27): the shared watch code is in the host bundle whether or not the app calls `kernel.watch`, about 4.4 KB minified and 1.5 KB gzipped, measured 2026-11-27. *Limited by* the bundle-size page, which shows it, and a W2 task to load it on the first `kernel.watch`. *(Amended 2026-12-07: W2 does it through its own entry, point 47, and a bundle guard checks that an app without `kernel.watch` carries none of it.)*
- **The host API grows** by `kernel.watch` (points 30 to 34), `@experimental`. *Limited by* reusing the isolate client's watch logic over the host connection, so the bus worker gains nothing.
- **The isolate seam grows** by `bus.watch` and `useWatch`, so an isolate built with `0.2.0` needs a `0.2.0` host: a `0.1` host fails it at start with `runtime-too-old`, naming both versions, and there is no fallback over `subscribe` (point 26). *Limited by* ADR 0012: the failure comes at start, with a clear message, rather than at the isolate's first `watch`.
- **A mutation that worked now throws** (amended 2026-12-07, W2). An isolate that changes a watched value works in W1, and in a pool from `0.3.0`, or anywhere in dev, it throws (point 40). *Limited by* the TSDoc, which has said to treat values as read-only since W1; the API being `@experimental`; and dev freezing everywhere, so the error shows in dev before the isolate moves into a pool.
- **Some values can still be changed in a pool** (amended 2026-12-07, W2, and 2026-12-16): anything that isn't a plain object or an array, such as a typed array, a `DataView`, an `ArrayBuffer`, a `Date`, a `RegExp` or an `Error`, and a `Map` or `Set` through its own methods (point 40). A member that changes one changes it for the other members. *Limited by* the guide and the TSDoc, which state the rule and give examples.
- **Freezing a value that holds a `Map` or `Set` now also freezes the objects it holds** (amended 2026-12-16, point 40), so such a value takes longer to freeze than before, when nothing inside the `Map` or `Set` was frozen. An array of the same objects already costs this. Values with no `Map` or `Set` take the same path as before. Not measured on bench machine 1. *Limited by* one freeze per applied view in a pool, and dev only elsewhere.
- **Every pool has one more port and one more bus connection,** whether or not its members watch, and balancer pools that come and go attach and detach them (amended 2026-12-07, W2, point 35). *Limited by* the port's low cost; opening it on the first watch would put a round trip through the host before the first view.
- **Every isolate worker grows** by about 3 KB minified, in an own worker too, which has no hub (added 2026-12-16, point 35): the worker script carries the hub's code whether or not it runs a pool. #629 measured it on 2026-12-16: 52.8 KB to 56.0 KB minified for the worker, 52.4 KB to 55.5 KB for the bootstrap. *Limited by* the CI budget on each script (its recorded size plus 5%), which a PR that crosses one has to record again and explain; the bundle-size page shows the size.
- **A member that takes over 100 ms on a view is skipped** (amended 2026-12-07, W2, point 39), so in a pool it can get fewer views than it would in its own worker. *Limited by* the merged view it gets when it's done, which holds every key that changed, so it never shows a stale value for longer than it was busy.
- **The bus keeps snapshot maps for suspended isolates' topics** (amended 2026-12-07, W2, point 45): memory per topic, bounded by its retained keys, for as long as an isolate that watched it stays suspended. *Limited by* one map per topic, shared by every sleeper, and the devtools row that shows each one.
- **A keyed sleeper adds a key lookup to each append on its topic** (amended 2026-12-07, W2, point 46). *Limited by* one lookup per append whatever the number of sleepers, and only on topics that have one.

## Alternatives considered

- **`useTopic` becomes a watcher** (Q1), with the same signature. It already returns only the newest value, so most code wouldn't notice. But a watcher hands over the current value on attach, where `from: 'latest'` gives `undefined` until the next record, and a stable hook would then rest on `@experimental` machinery. Not taken for `0.2.0`; revisited when watchers go stable.
- **`useTopic` becomes a watcher, and `{ every: true }` keeps a stream** (Q1). A break that needs a codemod, for a feature that isn't stable yet. Not taken.
- **Credit, view size and grace as `KernelConfig.bus` settings from the start** (Q4). Settings are hard to remove once public, and nothing has measured a need. Not taken.
- **`seen` always on its own message** (Q11). One extra message per value on a slow topic, which is the regression the plant done-when rules out. Not taken.
- **`seen` always in `commits`** (Q25). Every burst would run at one view per commit interval, 10 a second by default, below the paint rate. Replaced by the burst rule.
- **Slots updated on every append** (Q27, which supersedes the first draft): a slot update and a dirty mark per watching port on each append, paid by every publisher. Not taken; views are built from the log when sent.
- **Copying values into slots** (Q26): a second copy of every watched key's value in the bus worker. Not taken; the bus points at the log's records.
- **An emulation over `subscribe` on an older host** (Q29). ADR 0012 fails the isolate before it runs, so it would be dead code. Not taken.
- **`kernel.watch` in W1** (Q8). No use case yet. Not taken on 2026-11-25; taken by the 2026-11-26 amendment (points 30 to 34), with the M9 shop as the use case.
- **The M9 shop's badge as a small isolate from the cart team** instead of `kernel.watch` (M9 grilling, Q17). It works without the amendment, but it puts the header's count in another team's remote only because the host can't watch. Not taken.
- **The badge reading `cart` with `kernel.subscribe`.** It gets every record of the cart on the main thread to show one number. Not taken.
- **The last part of a snapshot by convention** (2026-11-27, Q1): a full part of 512 means more follows, with an empty part when the snapshot divides exactly. No new field, but the client would have to know the part size, which point 20 keeps internal. Not taken; `more` says it in the message.
- **`last: true` on the final part** (2026-11-27, Q1). Every view after the snapshot is a single part, so each would carry `last: true`, or the client would need a case for views that aren't part of a snapshot. Not taken.
- **Counting only the records for a watch's keys** (2026-11-27, metrics Q2). A key lookup per append per watch, the work on append point 14 rules out. Not taken; the ratio says "records on the topic".
- **A counter on every append to a watched topic** (2026-11-27, metrics Q3). Small, but work on append. Not taken; the count comes from offsets when the metrics are read.
- **One runtime watch per `useWatch` component** (2026-11-27, adapters Q1). Simpler in the adapter, but a component mounting later starts empty and waits for the runtime or the bus. Not taken.
- **`useWatch(topic)` is `undefined` before the first view** (2026-11-27, adapters Q4), to tell "not loaded" from "empty". Every caller would need a check. Not taken; a separate field can say it later if a use case needs it.
- **A copy of the watch code in the host** (2026-11-27, host Q1). Two versions of the same rules could drift. Not taken.
- **A watch number echoed in every `view`** (2026-11-27, runtime Q1), to tell a replaced watch's views apart. Explicit, but a field on every view for what ordered delivery already gives. Not taken; the client counts its unanswered `watch` messages.
- **A key keeps its last value after retention removes it** (Q3). The watcher would then show values a replay can't, and the equivalence property would need exceptions. Not taken.
- **A pool's views on one member's port** (2026-12-07, W2 Q1). The bus would group the members of a worker and send one view on one member's port, with no new connection. But a member's `watch` changing the union would travel on another port than the views, and the client tells a replaced watch's views apart by counting unanswered `watch` messages on one ordered port (point 13). It would also need a member to carry the watch and a handover when that member leaves. Not taken; the hub has a port of its own (point 35).
- **Grouping in the runtime alone** (2026-12-07, W2 Q1). The first member to watch would carry the bus watch for the others, with the bus unchanged. The runtime doesn't check grants and the bus would count one watch for many members; it also needs the same handover. Not taken.
- **A copy of each value per member** (2026-12-07, W2 Q2). Members could change their copy safely, but cloning per member gives up the saving W2 is for. Not taken; values are frozen (point 40).
- **Leaving values unfrozen in pools, with only a note** (2026-12-07, W2 Q2). One member's change would show up in another member's view, possibly another team's. Not taken.
- **Freezing only values more than one member reads** (2026-12-07, W2 Q2). A mutation would work until another member watched the same key. Not taken.
- **Keeping each sleeper's own pointers** (2026-12-07, W2 Q3) instead of the topic's snapshot map. Exact per watch and also flat, but memory per sleeper rather than per topic. Not taken.
- **Waiting for every member, with no deadline** (2026-12-07, W2 Q11). One member stuck in `onView`, or a visual member on a hidden page, would stall the others on the topic. Not taken; point 39's 100 ms.
- **Serving a join from the hub's values with no message** (2026-12-07, W2 Q10). The bus would never check that member's grant or count it. Not taken; every watch sends a `join` (point 36).
- **Members known by name alone** (2026-12-07, W2 Q17). A restarted member's late `leave` from its old instance would remove the new instance's join. Not taken; a token per instance (point 36).
- **One sleeper entry per pool, under the hub** (2026-12-07, W2 Q20). The hub is detached after its members, when the bus no longer knows what they watched, the kernel's wake handler takes an isolate id, and a visual member's keys would wake the pool. Not taken; each member sleeps under its own id (point 42).
- **A burst within one commit interval of the `seen`** (2026-12-16, Q1), not one frame. It also ended every stuck burst, but a topic with records 100 to 200 ms apart would then send each `seen` at once, so such topics would send more `commits` than they do. Not taken; 16 ms (point 22).
- **Documenting a `Map` or `Set` as a gap, with no walk** (2026-12-16, first round, Q4). No code change, but a `Map` of objects, a natural shape for keyed state, would stay open to one member changing it under another. Not taken; the walk goes into their entries (point 40).
- **Freezing `ArrayBuffer`, `Map`, `Set` and `Date` as objects** (2026-12-16, second round, Q2), as point 40 first said. It stops new own properties, which nobody adds and structured clone drops anyway, and would let `Object.isFrozen` serve as the cycle guard. But `Object.isFrozen` would then say yes about a `Map` that `set` still changes, so "frozen" would stop meaning "can't change". Not taken; they stay unfrozen (point 40).
- **Freezing an `Error` and walking what it holds, or walking only its `cause`** (2026-12-16, second round, Q3). It would close the gap through `cause`, but an `Error` reaches a watcher only on a memory topic whose schema lets one through, no app is known to put one in watched state, and whether Firefox and WebKit keep `cause` through structured clone wasn't checked. Walking only `cause` would leave `message` open. Not taken; named in point 40's list, and looked at again if a case turns up.
- **A bench run on bench machine 1 before this amendment** (2026-12-16, second round, Q4), to put a figure on the cost of walking `Map` and `Set` entries. It would measure a microbenchmark, and the cost falls only on values that hold a `Map` or `Set`. Not taken; the cost is stated in words in Consequences.
- **A flag on the view, set by the bus when records arrived while the previous view was in flight** (2026-12-16, Q1). The client would treat a flagged view as a burst, which is exact, but it adds a field to the bus port's messages and changes the bus. Not taken; the client's own clock is enough (point 22).
- **Settling a visual isolate's `useWatch` on the page's paint** (2026-12-16, Q2), not on its worker's frames. A worker keeps its frame rate while the page's main thread is busy, so a visual isolate can render values the page paints later or not at all. Settling on the page's paint would save those renders, but the host sends an isolate no frame or patch-applied signal, so it needs a new host-to-isolate message and work in the host, the runtime and both adapters. Not taken; point 21 is unchanged, and it's looked at again if a measurement shows the extra renders cost something.
- **A lazy `import()` in the host alone** (2026-12-07, W2 Q5). The watch code would stay in `@isoloop/protocol`'s single entry, which a bundler keeps whole, so the main chunk would still carry it. Not taken; a subpath of its own (point 47).

Rules: `watch.use-topic-not-watcher`, `watch.no-seen-message`, `watch.no-slots-on-append`, `watch.key-kept-after-retention`, `watch.no-carrier-port`, `watch.no-clone-per-member`
