# Watchers

A watcher reads the current value of each key on a topic, not every record, for widgets that show the latest state.

## When to use it

Need history, sums or counts? Use `subscribe`. A sparkline draws every reading, a total adds every one up, and a counter counts every event. A watcher skips the values in between, with no error, so any of these would come out wrong.

A watcher is for code that shows the latest value: a price, a status, a gauge. It gets a snapshot when it starts, then only the keys that changed, and never more views than it can render. When values arrive faster than a component renders, it skips the ones in between.

| You want to | Use |
| --- | --- |
| Show the latest value, per key or for the whole topic | `useWatch`, or `ctx.bus.watch` outside a component |
| React to every record: history, sums, counts, side effects | `ctx.bus.subscribe`, or `kernel.subscribe` on the page |
| Show one topic's latest value in one component | `useWatch` or `useTopic`. Both draw only the newest value; `useWatch` also skips sending the ones in between |

Watchers are `@experimental` in 0.2.

```ts
import { defineIsolate } from '@isoloop/runtime';
import { count } from './topics';

export default defineIsolate({
  start(ctx) {
    // Every value, in order: a watcher would skip some and draw gaps.
    const points: number[] = [];
    const stop = ctx.bus.subscribe(count, (r) => {
      points.push(r.value);
      if (points.length > 50) points.shift();
      if (ctx.root) ctx.root.textContent = points.join(' ');
    });
    ctx.onShutdown(stop);
  },
});
```

## Watching in a component

`useWatch` is in `@isoloop/react` and `@isoloop/preact`, with the same signature in both. It needs the isolate's subscribe grant for the topic.

- **`useWatch(topic)`:** a `ReadonlyMap` from each key to its current value. It's empty until the first view arrives.
- **`useWatch(topic, { key })`:** that key's value, or `undefined` while it has none.

Records published with no key share the key `null`, so `useWatch(topic, { key: null })` reads them.

```tsx
import { defineIsolate, useWatch } from '@isoloop/react';
import { topic } from '@isoloop/bus';
import { z } from 'zod';

const prices = topic('market.prices.v1', {
  schema: z.object({ price: z.number() }),
  retention: { kind: 'last-n', n: 10_000 },
});

function Price({ symbol }: { symbol: string }) {
  const quote = useWatch(prices, { key: symbol });
  return <span>{quote ? quote.price.toFixed(2) : '–'}</span>;
}

function Board() {
  const all = useWatch(prices);
  return <p>{all.size} symbols</p>;
}

export default defineIsolate(() => (
  <>
    <Board />
    <Price symbol="ACME" />
  </>
));
```

- **Many components, one watch.** Every `useWatch` on a topic in one isolate shares one watch on the bus. A component that mounts later shows the current value at once.
- **About one view per frame of the isolate's worker.** The bus sends the next view only after the worker's next frame following the render that shows this one. In a burst, a component gets about one view per frame, however fast the records come.
- **A visual isolate renders at its worker's frame rate,** not at the page's. A worker keeps its frames while the page's main thread is busy, so the isolate can render values that the page paints a frame or more later, or that a newer render replaces before the page paints them.
- **A render that never commits** never confirms its view, so the bus sends no more to it until it does.
- **StrictMode's** extra mount leaves one watch.
- **Treat the map and its values as read-only.** In an isolate with a worker of its own, and on the page with `kernel.watch`, the values aren't frozen, to save the time freezing would cost, except with `dev: true` on the kernel: then each value is deep-frozen before `onView` or the component sees it, so a change throws in strict code. In a pool the values are always frozen ([in a pool](#in-a-pool)). Only plain objects and arrays are frozen, including the plain objects and arrays a `Map` or `Set` holds, keys included; the `Map` or `Set` itself still changes through `set`, `add`, `delete` and `clear`. Typed arrays, `DataView`, `ArrayBuffer`, `Date`, `RegExp` and other objects inside a value are not frozen, nor is an `Error`, whose `cause` is frozen only if the value also reaches it through a plain object, an array, a `Map` or a `Set`. They can still change, so treat them as read-only too.

## Watching from code

In an isolate, `ctx.bus.watch(topic, onView, { keys? })` does the same outside a component. On the page, `kernel.watch` takes the same arguments.

```ts
import { defineIsolate } from '@isoloop/runtime';
import { count } from './topics';

export default defineIsolate({
  start(ctx) {
    const stop = ctx.bus.watch(count, (view, changed) => {
      for (const key of changed) console.log(key, view.get(key));
    });
    ctx.onShutdown(stop);
  },
});
```

- **`onView(view, changed)`:** `view` holds the current value of every key the watch reads, and `changed` the keys added, updated or cleared since the last call. The first call lists every key it holds.
- **`keys`:** watch only these keys. Default: every key the topic retains.
- **Pacing:** the next view waits until `onView` returns, or until its promise settles. An async `onView` that takes a second gets a view at most once a second, with only the newest value of each key.
- **The return value** ends the watch.
- **A refused watch,** without the subscribe grant, is reported to the host as a non-fatal error, as a refused `subscribe` is.

## In a pool

Isolates in one pool share a worker, and their watches share it too:

- **One view per worker.** The bus sends each view once to the pool's worker, whatever the number of members watching the topic. Each member's `onView` gets only the keys it watches.
- **Values are always frozen,** with or without `dev`, since the members share one realm: a change one member made would show in the others. A change throws in strict code. What's frozen and what isn't is the same as with `dev` ([read-only values](#watching-in-a-component)).
- **A member that waits is skipped.** A view waits at most 100 ms for each member's `onView` to settle. A member whose `onView` is still waiting then, for a promise or for a frame, is skipped, so the other members keep going. Once it settles, it gets one view with every key that changed meanwhile.
- **A member that computes holds up the pool.** The members share one thread, so while an `onView` runs, no other member gets a view, and the 100 ms limit can't interrupt it. Keep heavy work in its own worker ([what members share](pools.md#what-members-share)).
- **A refused watch** is reported for that member alone.

## Keys that go away

A key leaves the view when retention removes its newest record: on a `last-n` topic once enough newer records push it out, on a `time` topic once it's older than the limit, with or without new records. A compacted topic keeps each key's newest record, so its keys stay.

## After a bus restart

A watch carries on through a bus restart with no code of yours. It tells the new bus which values it already holds, and gets only what's different.

- **A persistent topic** comes back from disk, so usually little changes.
- **A memory topic** is lost in the restart. Its view comes back empty, and `onView` gets a call with every key it had in `changed`.

## While an isolate sleeps

Watches take part in [suspension](supervision.md#suspension-and-resume) as subscriptions do, and a woken isolate gets its views from a snapshot.

- **A record wakes a headless isolate** when it's on a topic the isolate watches. A watch with `keys` wakes it only for records on those keys; a watch without `keys` wakes it for any record on the topic. In a pool, a record that wakes one member wakes the whole pool.
- **A visual isolate** wakes when its surface is visible again, not for records on the topics it watches. In a pool it also wakes when anything wakes another member, and its own surface becoming visible wakes the pool.
- **A woken isolate starts in a new worker,** so its watches start again from a snapshot. While an isolate that watched a topic sleeps, the bus keeps track of each key's newest record on it. The snapshot then costs at most the topic's keys plus the records published since the topic's last snapshot, never more than the retained log, so the cost doesn't grow with the log's length.
- **After a bus restart,** the new bus has none of that, so the first snapshot of each topic reads its retained log once. A restart also wakes every suspended headless isolate.

## Limits

- **Values in between are skipped.** A watcher shows the newest value per key. Code that needs every record uses `subscribe`.
- **The second value after a quiet spell can be late,** by up to one commit interval (`bus.commitIntervalMs`, 100 ms by default). From the third value of a burst on, each view comes once the last one has settled: about one per frame of the isolate's worker for `useWatch`. On a loaded thread or behind a slow bus worker, a view can arrive 16 ms or more after the last one was confirmed. If it also comes one commit interval or more after the view before, it waits up to one interval again, so a watcher that is always that slow gets about one view per interval.
- **An unfiltered watch holds every retained key,** in the bus worker and in the isolate. With the kernel's `dev: true`, the bus warns once in the console when one holds more than 1,000. Pass `keys` to watch only the ones you show.
- **It needs a 0.2 host.** An isolate built with 0.2 fails on a 0.1 host with `runtime_too_old`, naming both versions. Its `start` is called before that host stops it.
- **The first `kernel.watch` waits for its code to load.** The page loads the watch code as a chunk of its own the first time it calls `kernel.watch`, so its first watch starts once the chunk has loaded. A page that never calls it doesn't load that code ([bundle size](bundle-size.md)).
- **Changing a watched value throws in a pool,** and anywhere with the kernel's `dev: true`. Code that changes a value in a worker of its own without `dev` works, and throws once the isolate moves into a pool. Some values can still be changed ([read-only values](#watching-in-a-component)), and in a pool a change to one of those shows in the other members.
- **Freezing takes time on every view** in a pool, and everywhere with `dev: true`. The more objects a value holds, the longer it takes, and that includes the objects in a `Map` or `Set`.
- **A pool member that waits misses views.** A member whose `onView` waits more than 100 ms on a view, for a promise or for a frame, is skipped, so it can get fewer views than in a worker of its own. When it's done, it gets one view with every key that changed meanwhile.
- **A pool member that computes slows every member's views.** An `onView` that keeps the thread busy isn't skipped: no other member gets a view until it returns. Keep heavy work in its own worker ([what members share](pools.md#what-members-share)).
- **A sleeping isolate's topics use memory in the bus worker:** an entry for each retained key of each topic it watched, for as long as it's suspended.
- **A hidden page's watched components wait.** Their next view waits for a frame, and a hidden page has none. When the page is shown again, they show the newest values. In a pool, the other members don't wait for them.
- **Watchers are `@experimental`** and may change before 1.0.

## See also

- [The bus](bus.md): topics, retention and subscriptions.
- [Isolates](isolates.md): the React and Preact hooks.
- [What Isoloop can't hide](limits.md): the costs that apply to every app.
