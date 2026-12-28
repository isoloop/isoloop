# M17: Sandboxed isolates (outline)

## Why and where

Today an isolate's worker runs on the page's origin, so it can `fetch` with the user's cookies, read and write IndexedDB, the Cache API and OPFS, and use `BroadcastChannel` and `navigator.locks`. The [system design](../design/system-design.md#11-security-posture) (§11) and [RFC 0001](../rfcs/0001-threaded-runtime.md#problem-goals-and-non-goals) plan an iframe tier for code you don't trust, and no milestone covered it before 2026-12-06.

Planned for `0.4.0`, before the next adapters: the sandbox changes how an isolate's worker starts and how pools work, so it settles before [M6 Vue, Svelte and Solid adapters](m6-adapters.md) build on it, and the adapter conformance suite can run each new adapter in both tiers. If M17 isn't ready for `0.4.0`, it moves to `0.5.0`, and the targets of its rules move with it; [M12 Tauri](m12-tauri.md) stays in `0.5.0`, after it ([releases table](roadmap.md#releases)). Added on 2026-12-06 and confirmed on 2026-12-09.

Same-origin isolates stay what they are: not a security boundary, as the README and RFC 0001 say. This milestone adds sandboxed isolates, an opt-in tier for code you don't trust, beside them.

## Goal

An app can run an isolate whose code it doesn't trust in a sandbox, planned as an opaque-origin sandboxed frame, with its input and output through the bus only, and without changing how first-party isolates run.

**Done when:** set with ADR 0031, when it's grilled.

**Depends on:**

- **`kernel.respond`,** in `0.3.0` with [M9 Large-file editor](m9-large-file-editor.md), row L6 ([ADR 0030](../adr/0030-kernel-respond.md)): requestable topics the host answers are how a sandboxed isolate reaches anything outside the bus.
- **[M11 Pure kernel core](m11-pure-kernel-core.md) and [M14 Big-file split](m14-big-file-split.md),** which change the same areas (next item). M14 Big-file split is done.

**Touches:** provisional, set at gate 2. Likely `packages/host` (the loader, worker start-up, pools) and `packages/balancer`, the same areas M11 and M14 restructure: the planning check for overlaps has to look at worker start-up, the loader, pools and the balancer.

## Starting points for ADR 0031 (to grill, not decided)

ADR 0031 is still to be written. It goes to review as *Proposed* in its own PR. These are the starting points it takes up:

- **Opt-in per isolate,** for example a manifest field `trust: 'first-party' | 'sandboxed'`. First-party stays the default.
- **An opaque origin:** the loader creates a hidden frame with `sandbox="allow-scripts"` (no `allow-same-origin`), which starts the isolate's worker from a `blob:` URL. The worker can't read the host's cookies, storage or OPFS, and has no storage of its own.
- **Input and output through the bus only:** requestable topics answered by the host with `kernel.respond` (`0.3.0`, [ADR 0030](../adr/0030-kernel-respond.md)), checked by grants.
- **Pools and the balancer stay within one tier.** For pooled isolates, sandboxing is per pool.
- **Relay or hand over.** Design §11 says the frame "forwards the same protocol"; the starting point here is a frame that hands the worker's ports over after set-up, so no message passes through it afterwards. The ADR settles which one, and updates §11 to match.

## Questions for the grill

1. A worker in an opaque-origin frame starts from a `blob:` URL, and its module imports are CORS requests with `Origin: null`. Which headers must the app serve (`Access-Control-Allow-Origin`, and `Cross-Origin-Resource-Policy` under COEP)?
2. `SharedArrayBuffer` and `crossOriginIsolated` inside the frame: do [M5 Shared-memory engine](m5-shared-memory-engine.md) and [M8 Watchers](m8-watchers.md) W3's shared slots still work for sandboxed isolates, or do they fall back to messages?
3. A CSP in the frame (`connect-src`) is inherited by a `blob:` worker. Offer a per-isolate network allow-list?
4. Cookies marked `SameSite=None` can still go with a request from the frame. What do the docs tell apps?
5. Does each engine give the frame a process of its own? The tier claims only what's measured.
6. Errors and kills: the host can't see the worker's `error` event directly. Does the frame relay it, and does removing the frame end the worker?
7. Cost: memory and start-up per frame, measured on the [M13 Benchmark gate](m13-benchmark-gate.md) bench.
8. Is M17 part of the [1.0 done-when](roadmap.md#the-10-done-when)?
9. Does the adapter conformance suite run each adapter in both tiers, and from which adapter on?

## Related

- [#657](https://github.com/isoloop/isoloop/issues/657): any first-party isolate can open the origin's OPFS and the bus's Web Lock. A sandboxed isolate can't reach either, but the gap stays open for first-party isolates, which keep running on the page's origin.
