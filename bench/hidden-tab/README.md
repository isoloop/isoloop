# Hidden-tab check

A page for checking by hand whether a browser slows the bus worker's delivery timer when the page's tab is hidden. [ADR 0028](../../docs/adr/0028-delivery-batching.md), decision 5: if it does, adaptive delivery turns off while the page is hidden.

The page runs this checkout's packages with the default `KernelConfig.bus.delivery`. A publisher isolate publishes about 100 records a second (one per 10 ms, from a timer in its worker) to a memory topic. A subscriber isolate stamps each arrival with `performance.timeOrigin + performance.now()`. The page works out gaps and delays from those stamps, so a slowed page timer can't skew them.

## Steps

1. From a fresh clone: `pnpm install && pnpm build`, then `pnpm hidden-tab`. It builds the page and serves it at `http://localhost:4813/`.
2. Open that URL in Chrome, then Firefox, then Safari (one at a time).
3. Leave the tab visible for about 10 seconds.
4. Switch to another tab for about 30 seconds, then come back.
5. Read the new row under "While hidden".

## Reading it

| Column | Meaning |
| --- | --- |
| Published/s while hidden, and before | Records the publisher sent per second. Much lower than before means the publisher's own timer was slowed, not the bus. |
| Longest arrival gap | The longest time between two records arriving. |
| Longest publish to arrival | The longest time from a record's publish to its arrival. |
| Arrived over 100 ms late | How many records took more than 100 ms. |

Gaps and delays under about 100 ms: the bus isn't slowed while hidden. Gaps and delays near 1,000 ms with the publisher still near 100 records a second: the engine throttles the delivery window timer, and the follow-up is "window off while hidden". Record the browser name and version from the line under the title with the result.

## Smoke test

`pnpm hidden-tab:smoke` (Chromium) checks that the page loads, records flow and the log adds a row. Headless Chromium can't hide a page, so the test tells the page it was hidden: it covers the page, not the browser's timers. It isn't part of CI.
