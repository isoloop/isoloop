# Watchers: the current value per key, without the stream

*M8 Watchers W1 write-up, 2026-11-30*

M8 Watchers W1's promise: **a second way to read a topic, for readers that only show state.** A watcher gets the current value per key and never the stream, so a widget that draws the latest price stops paying for the records in between. W1 is done when `bus.watch`, `kernel.watch`, `useWatch` in both adapters and the devtools rows ship as `@experimental`; when, on markets, watchers send fewer messages than subscriptions for the same widgets; when, on plant, slow topics cost no more than before; and when the equivalence tests pass. All four hold. It's in the `0.2.0-next.1` preview (`npm i @isoloop/react@next`).

## What you get

- **`useWatch(topic)`** in `@isoloop/react` and `@isoloop/preact` returns a `ReadonlyMap` of the current value per key. `useWatch(topic, { key })` returns one value, and `{ key: null }` reads records that have no key. Components on the same topic and key share one watch, so one that mounts later draws the current value at once, with no empty frame.
- **`ctx.bus.watch(topic, onView, { keys? })`** in any isolate, and **`kernel.watch`** with the same signature on the host: `onView(view, changed)` gets the map and the keys that changed since the last call.
- **Values follow retention.** When retention removes a key's newest record, the key clears from the view. A watcher on a quiet bus holds exactly what a reader replaying the topic from `earliest` ends with, and the property tests check that for random publishes under every retention kind, across a bus restart and a wake.
- **Pacing that follows the reader.** The bus keeps at most one view in flight per watch and sends the next only once the reader has settled the last. `useWatch` settles a view on the frame after its render commits, so a burst draws about once per frame. `bus.watch` settles when `onView` returns or its promise settles.

  > **Update, 2026-12-17:** a burst could instead be held to about one view per commit interval (100 ms by default). Fixed on `main` in [#719](https://github.com/isoloop/isoloop/pull/719); `0.2` doesn't have the fix.

- **Restart-safe.** After a bus restart, the client watches again with the versions it holds, and the bus sends only what changed. A memory topic lost in the restart resets to empty.
- **The devtools bus view** shows each watched topic's watches, live keys and the ratio in plain words: "showed 1 of every 40 records on the topic".

`useTopic` and `bus.subscribe` don't change. The guide's first line is the rule: **need history, sums or counts? Use `subscribe`.** A sparkline on a watcher would skip the values in between, with no error.

## On markets

Markets moved its two price tables and its alert rules to `useWatch` and kept everything that draws history on subscriptions: charts, sparklines, the heatmap, depth, trades. On bench machine 1 (x64 CPU, 4 cores capped at 2.0 GHz, bench mode on), 5 interleaved rounds against the same app on subscriptions ([isoloop/web#367](https://github.com/isoloop/web/pull/367)):

| Engine, placement | Subscriptions | `useWatch` | Change, median (lowest to highest round) |
| --- | --- | --- | --- |
| Chromium, own | 3,013 messages/s | 2,778 messages/s | −254/s, −8 % (−424 to −133) |
| Chromium, one | 2,595 messages/s | 2,268 messages/s | −324/s, −12 % (−342 to −35) |
| Firefox, own | 3,014 messages/s | 2,755 messages/s | −233/s, −8 % (−382 to −96) |
| WebKit, own | 2,961 messages/s | 2,693 messages/s | −279/s, −9 % (−436 to −160) |
| WebKit, one | 2,475 messages/s | 2,177 messages/s | −302/s, −12 % (−335 to −292) |

> **Update, 2026-12-17:** these figures were measured before the burst-rule fix ([#719](https://github.com/isoloop/isoloop/pull/719)), which can change them. Without the fix, a burst could be held to about one view per commit interval. The fix was measured on its own on bench machine 1, 2026-12-16 to 2026-12-17 (UTC): two local builds of `0.3.0-next.1` (`6c985e0`), one with the fix, under `placement=one` and `teams` ([isoloop/web#468](https://github.com/isoloop/web/pull/468)). On Chromium and Firefox, the fix raises `view` and `commits` by about 65 to 90 a second each, and all messages by about 205 to 285 a second. On WebKit, `view` rises by about 1 to 4 a second and all messages stay within the spread. On Chromium, main-thread CPU rises by about 10 pp and renderer CPU by about 14 to 15 pp. That run didn't measure watchers against subscriptions; [isoloop/web#470](https://github.com/isoloop/web/pull/470) did, with the fix, on 2026-12-17: about the same under `own`, and fewer messages under `teams` on every engine and under `one` on Firefox. The drop in messages and the CPU lean below were measured before the fix.

- **The bus carried the same load** on both builds: about 460 records and 413 publishes a second.
- **The drop is in `deliver`:** about 290 a second fewer. `view` adds 10 to 64 a second, and ports that only watch add about 45 `commits` a second for their `seen`.
- **Few values were skipped.** Markets' 80 price keys mostly change between frames, so the views carried 99 to 100 % of the records. What watchers saved here is messages, many values per `view`, not values.
- **Chromium's renderer CPU leaned about 8 pp lower** at both placements. The spreads reach just above zero, so five rounds can't rule out variation.
- **Typing, frames and recovery after a block** stayed within the spread.

## On plant

Plant moved one widget, the health score, to `useWatch` on a slow topic: one record a second per machine ([isoloop/web#360](https://github.com/isoloop/web/pull/360)). That's the case where `seen` rides on a `commits` the port sends anyway, and where the plan expected a cost to show if anything didn't line up.

- **Every record reached its watcher** on Chromium, Firefox and WebKit, and nothing stalled.
- **No cost showed beyond the spread** between rounds, at 1 and 5 kHz.
- **One gap leaned one way without an explanation:** on Firefox at 5 kHz, recovery after a 3 s block was slower with the watcher in 4 of 5 rounds (median +694 ms).

## Found on the way

- **`useWatch` was drawing once per record, not once per frame.** In the first build, a view was settled as soon as React committed. In a burst, `seen` went at once and the next view followed straight away, so the component re-rendered for nearly every record: 240 to 277 new values for 300 records in a test, about 23 frames' worth. It now settles on the next animation frame ([#535](https://github.com/isoloop/isoloop/pull/535)). On a hidden page, where browsers don't run frames, its views wait and then show the newest values.
- **A WebKit test failure that wasn't watchers.** Markets' parity test kept failing on CI's WebKit with `placement=one`. Sampling the bus every 250 ms on CI showed the same failures on the build without watchers. A worker shared by many isolates went `blocked` for up to 2.4 s on CI's VMs, and the test read a half-filled table as final. The test now waits for the table to match ([isoloop/web#365](https://github.com/isoloop/web/pull/365)). Two related problems stay open, neither about watchers: the long blocks themselves ([#540](https://github.com/isoloop/isoloop/issues/540)), and a run where the trades table really lost records ([isoloop/web#366](https://github.com/isoloop/web/issues/366)).

## What it costs

- **Bundle size,** measured against `main` the day each landed:
  - the bus worker +5.1 KB minified;
  - an isolate's bootstrap +3.5 KB, and the worker +3.4 KB;
  - every host page +4.4 KB minified (+1.5 KB gzipped), whether or not it calls `kernel.watch`. Loading that code on first use is planned for W2.
- **Behaviour you opt into:** values in between are skipped; the second value after a quiet spell can wait up to one commit interval (100 ms by default); an unfiltered watch holds an entry for every retained key, with a dev warning past 1,000. An isolate built with watchers needs a `0.2` host.

The [watchers guide](../guide/watchers.md) and [limits](../guide/limits.md) have the details.

## What W1 didn't do

- **W2, `0.3.0`:** one watch per pool worker shared by its members, waking a suspended isolate from a snapshot, and the host's watch code loaded on first use.
- **W3, `0.4.0`:** views in shared memory, with no messages per update.
- **Port message counts in the bus metrics.** This write-up's counts come from a test-side probe that wraps `postMessage` in every thread. A counter in the feed itself would make them part of the devtools.
