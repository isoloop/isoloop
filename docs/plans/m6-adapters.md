# M6: Vue, Svelte and Solid adapters (initiative, outline)

**Goal:** isolates can be written in Vue, Svelte and Solid, as they can in Preact and React today, without changing the `isoloop-dom@1` format.

**Done when:** each of Vue `^3`, Svelte `^5`, and Solid `^1` and `^2`, has an adapter that passes the [M3a](m3a-adapters.md) adapter conformance suite on each major, with a DOM usage log, a smoke test and one small example app. No benchmarks and no dashboard ports: a framework port of markets or the plant would measure the framework, not Isoloop.

**Depends on:** 0.1 ([M4](m4-devtools-release.md)). The adapters only add packages and members of the DOM subset, so they don't have to land before the API freeze. Comes after [M17 Sandboxed isolates](m17-sandboxed-isolates.md), so the adapter conformance suite can run each adapter in both tiers; one framework per minor, from `0.6.0` to `0.8.0` (the [releases table](roadmap.md#releases)).

Gets a full task list per epic when it's next to start. Decided in a grilling on 2026-11-16; [ADR 0010](../adr/0010-own-render-bridge.md#amended-2026-11-16-adapters-after-01) records the order and the rules below.

## Epics

| Epic | Goal | Done when |
| --- | --- | --- |
| M6a Vue (`0.6.0`) | A short spike first: Vue's own renderer (`createRenderer` from `@vue/runtime-core`) building on the worker's nodes, against `@vue/runtime-dom` on the DOM subset. Then the adapter on the route that wins | The spike's write-up picks a route; the adapter passes the conformance suite on Vue 3 |
| M6b DOM group 2 (`0.6.0` with Vue if its spike needs it, otherwise `0.7.0`) | Our own HTML fragment parser in the worker (`innerHTML`, `insertAdjacentHTML`, `<template>`), plus `cloneNode` and `importNode`, all producing ordinary `isoloop-dom@1` records | Conformance cases for parsing and cloning pass; the host's sanitiser still sees every record |
| M6c Svelte (`0.7.0`) | The Svelte 5 adapter (runes; Svelte 4 isn't supported) | Conformance suite on Svelte 5 |
| M6d Solid (`0.8.0`) | The Solid 1 and Solid 2 adapter (Solid 2.0.0 went stable on 2026-11-17) | Conformance suite on Solid 1 and Solid 2 |

**Order:** one adapter per minor, so the easier one doesn't wait for the harder. M6a's spike comes first. If `createRenderer` works, Vue needs no HTML parsing and ships in `0.6.0` without M6b, which then ships with Svelte in `0.7.0`; otherwise M6b ships with Vue. Svelte comes before Solid because more people use it, and Solid reuses the same DOM work.

The `dom.html-parsing` rule keeps target `0.6.0`, since a rule takes one version; if M6b ships with Svelte, it lands in `0.7.0`.

## Rules

1. **No protocol change.** `isoloop-dom@1` is published from 0.1, so a new record kind would mean `@2`. Parsing and cloning happen in the worker and send ordinary insert records. Anything that needs a new host record goes to an ADR first.
2. **Our own parser, no library** ([ADR 0010](../adr/0010-own-render-bridge.md), group 2). Compiler output is well-formed and trusted, so a forgiving parser for well-formed markup is enough; it isn't the spec's full algorithm.
3. **Event delegation on `document`.** Solid delegates events at `document` and Svelte 5 at the root. The worker `document` is already an event target and events carry `composedPath`; each adapter's conformance cases check `target` and `composedPath` through delegation.
4. **Layout reads stay out.** Vue's `<Transition>` and Svelte's transitions read layout and call `element.animate`. As today, missing members throw `NotSupportedError`, with no fake layout values, and they're listed on the docs site's "What Isoloop can't hide" page.
5. **Majors, as ADR 0010 says:** each adapter declares its major as a peer range, the catalog pins one exact version per major, the tests run once per major and Dependabot moves each forward.

## Open risks

- Delegation and `composedPath` through a framework's own event system may need more of the `Event` interface than Preact and React use.
- Svelte's and Solid's compilers change output between minors; the DOM usage log per major catches it, at the cost of red update PRs.
- Vue's `createRenderer` route skips the DOM subset, so libraries used with Vue that expect a real `document` may still need the subset.
