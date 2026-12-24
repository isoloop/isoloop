---
'@isoloop/protocol': patch
'@isoloop/runtime': patch
'@isoloop/host': patch
'@isoloop/react': patch
'@isoloop/preact': patch
---

A burst of records on a watched topic now keeps its pace from its third view to its end (`@experimental` watchers). A view that arrives right after the previous view's `seen` goes out now counts as part of a burst and sends its own `seen` at once. Before, a burst whose second view came one commit interval or more after its first was held to about one view per interval (10 a second with the default 100 ms) until it ended. On a port that only watches, with no subscription beside it, this happened to every burst that followed a quiet spell. The second view after a quiet spell can still come up to one commit interval late (100 ms by default), because the first view's `seen` goes out with the next commits. From the third view on, `ctx.bus.watch` and `kernel.watch` get one view per settled `onView`, and `useWatch` about one per frame of its own thread. Watchers therefore do more work in a burst: more `onView` calls, more messages on the port and, for a visual isolate, more renders. A quiet topic, whose next view comes well after the last `seen` went out, still sends its `seen` with the next commits. A watcher on a loaded thread or behind a slow bus worker can drop back to about one view per interval. WebKit also stayed at about that rate when measured. The figures are in the limits guide (`docs/guide/limits.md`).
