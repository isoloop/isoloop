# The inspection feed

`kernel.inspect()` (**experimental**) gives a live view of a running page: its isolates, pools and bus, the kernel's events, and records copied from the bus as they're appended.

## When to use it

Use it to build a tool that watches or controls a running page. The devtools panel ([devtools guide](devtools.md)) and the dev MCP's `isoloop_*` tools ([agents guide](agents.md#in-development-the-dev-mcp)) both read it, and an app can read it too.

- **To watch a page by hand,** add the devtools panel instead.
- **A tool that reads only the app's own topics** doesn't need the feed: it subscribes like any isolate ([below](#the-inspect-grant-and-ctxinspector)).

## The Inspector

```ts
const inspector = kernel.inspect();

const { isolates, pools, bus, events } = inspector.snapshot();
const stop = inspector.on((m) => {
  if (m.t === 'event' && m.p.event === 'isolate:crash') console.warn(m.p.data);
});
const untap = inspector.tap(
  { topics: ['orders.*'], maxPerSec: 20, onSkipped: (n) => console.log(n, 'skipped') },
  (r) => console.log(r.topic, r.offset, r.preview),
);
// later
untap(); stop(); inspector.close();
```

Every message is plain, structured-cloneable data, the same for the host's `Inspector`, an isolate's `ctx.inspector` and the dev MCP's WebSocket.

| Call | What it does |
| --- | --- |
| `snapshot()` | Isolates, pools, the bus (its state, restart count and latest metrics) and the last 200 events. |
| `on(fn)` | Feed messages from now on (below). Returns the function that stops them. |
| `tap(o, fn)` | Copies records appended to topics matching `o.topics` to `fn`, at most `o.maxPerSec` a second (default 50). The cap counts in fixed one-second windows (`openTap` in `packages/bus/src/server/tap.ts`), so up to twice `o.maxPerSec` can arrive within about a second, either side of a window boundary. `o.onSkipped` gets each count of records left out over the cap, at most once a second. Returns the function that ends it. Throws `bus_unavailable` without contracts. |
| `records(topic, { last })` | The last `last` records the topic still retains (at most 100), oldest first. Rejects with a `BusError`. |
| `restart(id)`, `kill(id)`, `block(id, ms)` | The controls (below). |
| `close()` | Stops this inspector's listeners and taps, and makes its controls reject. `snapshot()` still works. |

**Messages** (`m.t`, with the payload in `m.p`):
- `event`: a kernel event as it happens (`isolate:state`, `isolate:crash`, `isolate:failed`, `bus:crash`, `bus:recovered`, …), sent at once.
- `beats`: each isolate's latest beat (lag, busy time), coalesced to about one message a second.
- `metrics`: the bus's latest figures (per topic: rates, head offset, retained count; per subscription: lag, credit, and experimental deliveries a second and records per delivery; per isolate port: messages a second by type; rejected publishes), at most one a second. The snapshot's `bus.delivery` is `{ windowMs, max }` when `KernelConfig.bus.delivery` was set, and absent otherwise.
- `memory`: each isolate's memory after a measurement, at most one every 5 s, only where memory can be measured (below).

The format is versioned and grows by additions only: a reader ignores fields and message types it doesn't know.

**Records** from `tap()` and `records()` are previews: topic, offset, key, time, producer, `req` (the request's id and `via`) when there is one, the value's estimated size in bytes (`bytes`), the total size of the `Blob`s and `File`s in it when there are any (`blobBytes`: `bytes` counts each as about 8 bytes), and the value as text of at most 2,048 characters (`preview`, with `truncated` when it was cut). A schema's output can hold a value that throws when it's read, such as a getter: if that stops the text, `preview` is `[Unreadable]`, and if it stops the size, `records()` gives 0 for `bytes`. The records around it still come. A tap isn't a consumer: it has no cursor or credit, and isn't in the bus figures. It's opened again after a bus restart; records appended while no bus runs aren't seen.

## Cost

Nothing runs for the feed until a reader listens, apart from a ring buffer of the last 200 supervisor and bus events, kept from the kernel's start so a reader that arrives after a crash still sees it. While a reader listens, events go out as they happen, and beats and bus metrics once a second.

A tap or a `records()` read also does work in the bus worker for each record it sends: it writes the preview, which stops at 2,048 characters, and goes through the whole value once to add up its `Blob`s and `File`s. That pass visits every entry of the value, as the check against `maxRecordBytes` does for a record it accepts, so its work grows with the number of entries in the value, not with the size of the files. The check runs on the value as it was published and the pass on the schema's output, so `maxRecordBytes` doesn't limit the pass where a schema's output is larger than its input. A tap's `maxPerSec` limits how often this happens, and a read sends at most 100 records. Records over the cap cost neither.

Measured on the plant dashboard at 5 kHz, feed open against closed, 5 rounds on a dedicated bench machine (a laptop-class x86 CPU, 4 cores at 2.0 GHz, Chromium 158 and Firefox from Playwright 1.65, the library at `ce4dc9a`, the same code as `0.1.0-next.3`; [investigation](../investigations/inspect-feed-cost.md)):
- **Main-thread CPU:** gaps of −0 pp (−2 to +1) on cross-origin isolated Chromium and +0 pp (0 to +0) on headless Chromium.
- **CPU, all threads:** +1 pp (−7 to +1) on cross-origin isolated Chromium, where the feed also measured memory; −3 pp (−13 to +7) on headless Chromium.
- **Memory, first reading:** before GC, +3 MB (−3 to +7) on isolated Chromium and +4 MB (+2 to +7) on headless Chromium, where every round had the feed side higher. After a forced GC both spreads cross zero.
- **Firefox:** recovery after a 3 s block was faster with the feed open in all 5 rounds (median −110 ms, −297 to −4), which isn't explained yet.
- **The ring buffer:** about 18 KB as JSON on Chromium and 15 KB on Firefox, full within plant's first seconds.

Medians with their lowest-to-highest spread. That's one page, one load and one machine, with a reader that does nothing with what it gets. A tap wasn't open. CI's *Comparison (plant)* workflow runs a 3-round version weekly, report-only.

## The `inspect` grant and `ctx.inspector`

An isolate reads the feed through the `inspect` grant:

```ts
import toolUrl from './my-devtool?isolate';

kernel.spawn({ id: 'my-devtool', src: toolUrl, surface: document.getElementById('devtool')!, grants: { publish: [], subscribe: [], inspect: true } });
```

```ts
import { defineIsolate } from '@isoloop/runtime';

export default defineIsolate({
  async start(ctx) {
    const inspector = ctx.inspector!;      // undefined without the grant
    const snap = await inspector.snapshot();
    inspector.on((m) => { /* … */ });
  },
});
```

- **A port of its own:** the feed comes over a port from the host, not through bus topics. It keeps working while the bus restarts, and its traffic isn't in the bus figures it shows.
- **Never pooled:** spawning a pooled isolate with `inspect: true` fails with `invalid_config`, because a pool merges its members' grants.
- **The same calls** as the host's `Inspector`, asynchronous where they cross the port: `snapshot()`, `records()` and the controls return promises. It has no `close()`: the port ends with the isolate, and its controls then reject.

A tool that reads only the app's own topics needs no grant: it subscribes like any isolate. Only the kernel's feed needs `inspect`.

## Controls

| Control | What it does |
| --- | --- |
| `restart(id)` | Restarts the isolate, as `kernel.restart(id)` does. |
| `kill(id)` | Ends the isolate's worker as a crash (`worker_error`), so the supervisor restarts it like any other. Resolves once the kill is sent, not when the isolate is back. |
| `block(id, ms)` | Busy-loops the isolate's worker for `ms`, at most 10 s, so you can watch containment work: its beats stop, it shows as `blocked` (its `lagMs` keeps the last beat's value until the block ends), and past the kernel's limit it's restarted. |

- **Pools:** for a pooled isolate, `kill` and `block` act on the pool's worker. A kill crashes and restarts every member, and the feed shows each one.
- **Errors:** they reject for an unknown id, and once the inspector is closed or its port has ended.
- **No production gate:** nothing stops them in a production build. Whoever holds an `Inspector`, or an isolate with `inspect`, can use them. The app grants that, the same as any other grant.

## Where an isolate's code came from

An isolate whose `src` names a source scheme registered in `KernelConfig.sources` has `source: { scheme, detail }` in the snapshot's isolates (**experimental**). `detail` is what the scheme's `detail(rest)` returns for the part of `src` after `<scheme>:`, or that part as written when the scheme has no `detail` or it throws; for `mf:` from `@isoloop/federation`, it's the remote's entry URL. An isolate loaded by URL has no `source`, and `kernel.isolates()` doesn't carry it.

## Memory per isolate

Where the page is cross-origin isolated (COOP `same-origin`, with COEP `require-corp` or `credentialless`) and the browser has `performance.measureUserAgentSpecificMemory()`, which today means Chromium, the host measures the page's memory and attributes it to each worker by its URL:
- **When:** only while a reader listens, at most every 5 s.
- **Where it shows:** in the snapshot's isolates (`memory: { bytes, at, shared? }`) and as `memory` messages.
- **For a pool member,** the figure is the whole pool's worker, marked `shared`.
- **It's coarse and seconds old.** Chromium answers a measurement at its next garbage collection: in Playwright's Chromium 158, the first figure came 16 s after a reader started listening, then about every 17 s (isoloop#259). A reader should show the figure's age.
- **Only workers started from `@isoloop/runtime/worker`** are attributed, which is what `virtual:isoloop/workers` gives you with `@isoloop/vite` (see the [hosting guide](hosting.md) for the entry without Vite).
- **Elsewhere,** there's no `memory` field: Firefox, WebKit, and any page that isn't cross-origin isolated.

`@isoloop/vite`'s `crossOriginIsolated` (`true` or `'credentialless'`) sends the two headers from the dev and preview servers. In production, the host has to send them; the [hosting guide](hosting.md) lists them.

## Limits

- **It's `@experimental`.**
- **A tap is a sample,** capped per second in fixed windows, and records appended while no bus runs aren't seen ([The Inspector](#the-inspector)).
- **`blobBytes` counts a file once per place on WebKit.** Elsewhere a `Blob` or `File` a value holds twice is counted once. WebKit gives the bus a separate object for each place, so there it's counted each time.
- **The controls have no production gate.** Whoever holds an `Inspector`, or an isolate with `inspect`, can restart, kill and block ([Controls](#controls)).
- **Memory per isolate is Chromium-only,** on cross-origin isolated pages, and the figures are coarse and seconds old ([Memory per isolate](#memory-per-isolate)).

## See also

- [The devtools panel](devtools.md) and [tools for agents](agents.md), which read the feed.
- [Hosting](hosting.md), for the headers memory per isolate needs.
