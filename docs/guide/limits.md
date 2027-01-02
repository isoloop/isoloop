# What Isoloop can't hide

What changes for code that runs in an isolate, what Isoloop costs, and what it doesn't protect against, so you can judge whether it fits before you adopt it.

## When to use it

Read this page before you move existing code into isolates, or before you pick a third-party library for one. Most of what follows comes from one fact: an isolate runs in a worker, and a worker has no DOM, no layout and no synchronous line to the page. Isoloop's render bridge sends each isolate's changes to the page, which applies them. Code that only builds and updates DOM works as it does on the page. Code that asks the page a question and needs the answer at once doesn't.

If none of the limits below stop you, carry on with the [hosting guide](hosting.md).

## Layout, focus and scrolling are asynchronous

The worker has no layout, so it can't answer layout questions synchronously. The DOM an isolate sees leaves these out on purpose, with no fake values:

- **Sizes, positions and animations:** these throw a `NotSupportedError` whose message says what to use instead, so a library that reaches for one fails at that line rather than on a `NaN` size later:
  - the methods `getBoundingClientRect()`, `getClientRects()`, `animate()` and `getAnimations()` on every element, and `getComputedStyle()` on the worker's `window`;
  - reading `offsetWidth`, `offsetHeight`, `offsetTop`, `offsetLeft`, `offsetParent`, `clientWidth`, `clientHeight`, `clientTop`, `clientLeft`, `scrollWidth` or `scrollHeight`.

  The members exist, so a feature check such as `'animate' in el` finds them and the call then throws. Other members the worker's DOM doesn't have are absent: calling one throws a `TypeError`, and reading one gives `undefined`.
- **Focus:** elements have no `focus()` method, and `document.activeElement` is always `null`.
- **Scrolling:** `scrollTop` and `scrollLeft` are read only, as of the last `scroll` event the element got, and stay `0` until the element listens for `scroll`. The page owns scrolling.
- **Selection and editing:** there's no `Range`, no selection API and no `contenteditable`.

Ask the page instead, through `ctx.host` (`useHost()` in React and Preact). Each call first sends the isolate's pending DOM changes, so the page answers about what you rendered last:

| Call | Resolves with |
| --- | --- |
| `measure(node)` | the node's box relative to the isolate's surface, `{ x, y, width, height }` |
| `focus(node)` | nothing, once the page has called `focus()` on the node |
| `scrollIntoView(node, { behavior?, block?, inline? })` | nothing, once the page has called `scrollIntoView()` (a smooth scroll may still be moving) |
| `requestCanvas(node, { width?, height? })` | an `OffscreenCanvas` for a rendered `<canvas>`, to draw on from the worker |

A failed call rejects with a `HostCallError`, whose `code` says why: `timeout` when there's no answer within 5 s, `not_found` for a node the page hasn't rendered, and `no_surface` in a headless isolate, which has nothing to measure.

```tsx
import { defineIsolate, useHost } from '@isoloop/react';
import { useRef, useState } from 'react';

function Measured() {
  const host = useHost();
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const measure = async () => {
    if (!box.current) return;
    const rect = await host.measure(box.current);
    setWidth(rect.width);
  };
  return (
    <div ref={box} onClick={() => void measure()}>
      {width > 0 ? `${width}px wide` : 'Click to measure'}
    </div>
  );
}

export default defineIsolate(Measured);
```

A library that measures on every render (tooltips that position themselves, virtualised lists, auto-sizing text) needs rewriting around these calls, or it belongs on the page rather than in an isolate.

## Globals that libraries reach for

In an isolate with a surface, `document` is the render bridge's DOM subset and `window` is the worker's own global. A headless isolate has neither. That breaks some libraries in ways that are easy to miss:

- **`document.body`** is a detached element. A widget that appends a portal, a tooltip or a modal to it renders nothing on screen. Render it inside your own root instead.
- **`localStorage` and `sessionStorage`** don't exist in workers. `IndexedDB` does. To keep state across a restart, publish it to a topic ([persistent topics](hosting.md#persistent-topics-and-a-discarded-tab) survive a reload).
- **The page's `window`** isn't there: no `innerWidth`, `matchMedia` or `history`, and `location` is the worker script's URL. Navigation goes through `host.navigate`, with the `navigate` grant ([contracts and grants](contracts.md)).
- **Stylesheets that code imports.** CSS that an isolate's code imports isn't loaded: a worker has no page to add it to. A widget that imports its own stylesheet renders unstyled, and under `vite dev` it can fail to load. Pass the CSS to `ctx.styles` instead, as a string ([hosting](hosting.md#limits)).
- **Tags the page won't create.** The page builds only allow-listed HTML and SVG tags: an unknown tag becomes a `div` (`g` inside SVG), and `script`, `iframe`, `style` and `on*` attributes are never created. URLs are limited to `http(s):`, `mailto:` and relative ones. A widget that injects a `<script>` or an embed doesn't work in an isolate.

## Input arrives a moment later

The page listens for input and forwards it to the isolate as a message. Only these events are forwarded, and only to a node that listens for them: `click`, `dblclick`, `input`, `change`, `keydown`, `keyup`, `submit`, `focusin`, `focusout`, `pointerdown`, `pointerup`, `pointermove` (once per animation frame) and `scroll` (once per frame per node). A canvas handed over by `requestCanvas` also gets `resize`. What follows from that:

- **Other events never arrive.** The worker's DOM accepts a listener for any event, and `onwheel` and the like exist, but a listener for an event outside the list above never runs. That includes:
  - **drag and drop:** `dragstart`, `dragover` and `drop`, and a `DataTransfer` can't cross to the worker. Build drag with pointer events, or keep it on the page;
  - **`wheel`:** a widget that zooms or scrolls on the wheel gets nothing; the page scrolls as usual, and `scroll` is forwarded once per frame to a node that listens for it;
  - **`contextmenu`:** the browser's own menu opens;
  - **`copy`, `cut` and `paste`:** the clipboard events, and so the clipboard data they carry;
  - **IME composition:** `compositionstart`, `compositionupdate` and `compositionend`. The `input` event is forwarded, but not the stages of a composition.

  Keep such a control on the page, or take what you need through the events that are forwarded.
- **`preventDefault()` comes too late.** By the time the isolate runs its handler, the page has already done the default action. The page prevents two defaults itself: every `submit`, and, with routing on, plain clicks on same-origin links, which go to the router.
- **Pointer timing is coarser.** Moves are coalesced to one per frame, and each reply takes a round trip. Drawing that follows the pointer (a freehand canvas, a slider dragged across a chart) lags by about a frame more than the same code on the page.
- **Every interaction has a fixed cost.** In Chromium, a worker's reply to an input waits until after the next frame. In the markets dashboard at Heavy, that came to about 30 ms of typing latency in every Isoloop variant, against 5–10 ms for native, on Chromium and WebKit (Playwright 1.64.1 on a 32-core WSL2 machine, 2026-11-08).
- **Events from the page are never trusted.** `isTrusted` is always `false` in the worker, including for forwarded input, so code that checks it treats every event as synthetic.

## What it costs

An isolate's computation moves off the main thread, but showing what it computed still costs the main thread time: one thread per document applies every DOM change. On top of that, Isoloop costs CPU across threads, memory and start-up time.

On the plant dashboard (72 widgets), native + workers against Isoloop's `matched` placement, in Chromium at 5 kHz, measured on a dedicated machine with 4 physical cores fixed at 2.0 GHz, Isoloop build `0.0.0-next.b8ffdcf` (the one `plant-v0.1.0` uses), 2026-11-13 ([results](https://github.com/isoloop/web/blob/9b50967b0971871ec9671d7dce8d115eb16f6d19/apps/dashboards/plant/comparison/final/README.md)):

Each row is Δ, Isoloop minus native + workers: the median of the paired differences over 5 interleaved rounds, so a negative figure is lower with Isoloop. The first two rows are gains; the other three are costs.

| | Δ | |
| --- | --- | --- |
| Main-thread CPU | −53 percentage points | gain |
| Typing latency | −28 ms | gain |
| CPU across all threads | +19 percentage points | cost |
| Memory 16 s in, after GC | +51 MB | cost |
| Time to first data | +294 ms | cost |

Other devices and engines tell a different story:

- **On an older iOS phone** (Safari 16.6, 2026-11-13), the plant dashboard's native build held 60 frames a second at 1 and 5 kHz, and the Isoloop placements did worse the more workers they used: at 5 kHz, 59.5 frames a second with 1 worker and 5.6 with 105.
- **In Playwright's WebKit on Linux,** every frame a worker draws on a transferred canvas costs the main thread time, so pages with many canvas widgets slow down there. Safari 26.5 on a recent iPadOS tablet doesn't show it.
- **Each worker has its own heap.** The kernel warns past 32 live workers (`workers.budget`, [hosting](hosting.md#placement-rules)). [Pools](pools.md) share a worker to save memory, at the cost of a shared event loop and fate.
- **A pool freezes the built-ins.** Before its first member loads, a pool worker freezes the prototypes and constructors of the standard built-ins (`Object`, `Array`, `Promise`, `Map`, the typed arrays and the rest, plus `Math`, `JSON` and `Reflect`), so one member can't change them for the others. A library that patches one, such as a polyfill that adds a method to `Array.prototype`, throws a `TypeError` in strict code. Isolates on their own worker are not frozen.
- **Every worker times its members' callbacks,** with or without `@isoloop/balancer`, to report `busyMs`. Before any isolate loads, the runtime wraps `setTimeout`, `setInterval`, `requestAnimationFrame`, `queueMicrotask`, `requestIdleCallback` and `MessagePort` listeners, so each callback costs two extra clock reads and a little bookkeeping. With empty callbacks in a worker, on bench machine 1 (x64 CPU, 4 cores capped at 2.0 GHz), in Playwright 1.65.1's browsers, 2026-11-25 (`pnpm bench:busy`), callbacks a second without the wrapping → with it:

  | Callback | Chromium 159 | Firefox 159 | WebKit 27.2 |
  | --- | --- | --- | --- |
  | `setTimeout`, 100,000 at once | 241,000 → 192,000 | 227,000 → 145,000 | 246,000 → 201,000 |
  | `setTimeout` then `clearTimeout` | 622,000 → 515,000 | 428,000 → 168,000 | 836,000 → 702,000 |
  | `MessagePort` ping (`onmessage`) | 167,000 → 135,000 | 132,000 → 115,000 | 88,000 → 84,000 |
  | `requestAnimationFrame`, 100,000 in one frame | 1.8 million → 608,000 | 752,000 → 272,000 | 909,000 → 532,000 |
  | `queueMicrotask` chain | 1.5 million → 562,000 | 234,000 → 131,000 | 23.8 million → 2.3 million |

  That is 0.3 to 1.5 µs more per callback in Chromium, 0.2 to 0.9 µs in WebKit, and 1.1 to 3.6 µs in Firefox. A worker that runs 10,000 callbacks a second spends up to about 15 ms of each second on it in Chromium, and up to about 36 ms in Firefox. Promise continuations (`await`, `.then`) aren't wrapped and cost nothing extra.

The full figures, for every dashboard and placement, are on [Benchmarks](https://isoloop.dev/benchmarks/). Every recorded run, in both directions, is in [`isoloop/web`'s plant comparison](https://github.com/isoloop/web/blob/9b50967b0971871ec9671d7dce8d115eb16f6d19/apps/dashboards/plant/comparison/README.md).

## A watcher skips values

A [watcher](watchers.md) (`useWatch`, `ctx.bus.watch`, `kernel.watch`, `@experimental`) shows the newest value per key, and that has costs of its own:

- **Values in between are skipped,** with no error. A sparkline, a sum or a count built on a watcher comes out wrong. Use `subscribe` for those.
- **The second value after a quiet spell can be late,** by up to one commit interval (100 ms by default). From the third value of a burst on, each view comes once the last one has settled: about one per frame of the isolate's worker for `useWatch`. A watcher on a loaded thread or behind a slow bus worker can drop back to one view per commit interval.
- **A view per frame is a render per frame, and that costs CPU.** In a burst, `useWatch` renders about once per frame of its worker, and the page applies each render. On the markets dashboard in Chromium, under `placement=one`, before and after the fix that stops a burst being held at one view per commit interval:

  | Figure | Burst held | One view per frame |
  | --- | --- | --- |
  | Views a second, the two price tables | about 15 | about 105 |
  | DOM changes the page applies, a second | about 32 | about 104 |
  | Main-thread CPU | 12.4 % | 22.2 % |
  | Renderer CPU, all threads | 89.6 % | 102.9 % |

  The two columns are medians over 5 rounds. Each round also gives a rise: the figure with one view per frame, minus the figure without. The median of those rises is 9.8 percentage points for main-thread CPU and 14.1 for renderer CPU. For renderer CPU that differs from the gap between the two medians in the table (13.3), because the median of the differences needn't equal the difference of the medians. Under `placement=teams`, a pool per team, the rises are 9.5 and 14.7 percentage points. Typing, late frames and frame time stayed within the spread between rounds.

  Firefox got 87 views a second under `placement=one` and 80 under `teams`, and reports no CPU figures here. WebKit got 9 to 14 views a second in both columns, about one view per commit interval; these runs don't explain why. In the later build, where a pool's members share one watch (`6850c30`), Chromium's main-thread CPU was 22.1 % under `placement=one` and 21.6 % under `teams`, the same level as before the sharing.

  Bench machine 1 (x64 CPU, 4 cores capped at 2.0 GHz), Playwright 1.65.0's browsers, 2026-12-16 to 2026-12-17 UTC, unreleased builds of isoloop `main`: `6c985e0` before and after the fix that stops a burst being held at one view per commit interval, and `6850c30` with pools sharing a watch. All figures are in the [results](https://github.com/isoloop/web/blob/a7fd665d852c6ed3bb5419fe9fa6bd4590727982/apps/dashboards/markets/comparison/m8-w2/README.md).
- **An unfiltered watch holds every retained key,** in the bus worker and in the isolate. Retention bounds it, and with `dev: true` the bus warns past 1,000 keys. Pass `keys` to watch fewer.
- **It needs a 0.2 host.** An isolate built with 0.2 fails on a 0.1 host with `runtime_too_old`. Its `start` is called before that host stops it.
- **The first `kernel.watch` waits for its code to load.** The page loads the watch code as a chunk of its own on the first call, so a page that never calls `kernel.watch` doesn't load it ([bundle size](bundle-size.md)).
- **In a pool, watched values are frozen,** and everywhere with `dev: true`. Code that changes one throws in strict code, so an isolate that changed a watched value in its own worker breaks when it moves into a pool. Freezing takes time on every view, more for values that hold more objects.
- **Some values still change in a pool:** typed arrays, `DataView`, `ArrayBuffer`, `Date`, `RegExp`, an `Error`, and a `Map` or `Set` through its own methods. A member that changes one changes it for the other members ([read-only values](watchers.md#watching-in-a-component)).
- **A pool member that waits misses views.** One whose `onView` waits more than 100 ms on a view is skipped, and gets one view with every key that changed once it's done. One that computes isn't skipped: it holds up the views of the whole pool until it returns ([what members share](pools.md#what-members-share)).
- **The first snapshot of a topic after a bus restart reads the log.** A woken isolate's snapshot costs at most the topic's keys plus the records published since the topic's last snapshot, but a restarted bus has kept nothing, so the first snapshot of each topic reads its whole retained log once.

## Browsers and the first paint

- **Supported browsers:** Chrome 108, Firefox 114 and Safari 16.4 or later. `createKernel` checks module workers, `MessageChannel`, adopted stylesheets and the origin private file system first, and throws a `KernelError` with code `unsupported_browser` naming what's missing. Catch it and show a plain-HTML version of the page.
- **Checks before your app loads** go in a script file from your own origin. The policy in the [hosting guide](hosting.md#content-security-policy) allows no inline scripts.
- **No server-side rendering.** An isolate's content appears once its worker has started and rendered. Put anything that must be there at first paint in the page's own HTML.

## Not a security boundary

Isolates run on the page's origin. An isolate can `fetch` with the page's cookies and read that origin's `IndexedDB`. Isoloop contains failures (a crash, a hang, a runaway loop) from code you trust but that may break: other teams' widgets, generated code you've reviewed. It doesn't contain hostile code. For code you don't trust at all, use a cross-origin iframe.

Pooled isolates also share a worker's globals, and visual members share one document, so they can read each other's DOM and input ([pools](pools.md)).

## Only the latest release is supported

Only the version on npm `latest` gets fixes. When a new minor becomes `latest`, earlier versions get no patch, so upgrade instead. Preview builds (`next`) are never supported. Before 1.0, a minor may break anything outside the isolate seam, so read each minor's changelog before you upgrade. To report a vulnerability, see [`SECURITY.md`](https://github.com/isoloop/isoloop/blob/main/SECURITY.md).

## Limits

This page is the list of limits for Isoloop as a whole. Each guide's own `## Limits` covers its feature, and a limit found there that applies to every isolate is added here too.

## See also

- [Hosting](hosting.md): the headers, CSP and CORS a page that runs Isoloop needs.
- [Worker pools](pools.md): what pooled isolates share.
