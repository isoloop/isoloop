# ADR 0010: Our own render bridge (`isoloop-dom@1`)

- **Status:** Accepted; amended 2026-11-07 (M3a, [below](#amended-in-m3a-2026-11-07)) 2026-11-16 (the adapters after 0.1, [below](#amended-2026-11-16-adapters-after-01)) and 2026-11-24 (`style` through the CSSOM, [below](#amended-2026-11-24-style-through-the-cssom))
- **Date:** 2026-11-05
- **Supersedes:** [ADR 0006](0006-render-bridge-over-remote-dom.md) (Remote DOM behind a `RenderBridge`)
- **Evidence:** the M1 task 4 spike, PR #23 (closed unmerged; its files hold `spikes/remote-dom/README.md` and the usage logs)

## Context

ADR 0006 adopted Shopify Remote DOM behind our own `RenderBridge`, gated by a spike. The spike ran Remote DOM 1.12.1 (polyfill 1.7.0) in a worker against a host applier of our own, and rendered Preact 11 and React 19 into the polyfill.

All three gate questions came back "yes": mutation records are plain, structured-cloneable data, nodes can carry our ids, and listener registration can be intercepted. Remote DOM would work. But the spike also showed what we'd be adopting:

1. **No `element.style`.** Both Preact and React crash without it; React already does at import time.
2. **Element properties aren't synced.** React writes `value`, `checked` and similar as properties, and those never leave the worker.
3. **No `HTML*Element` classes.** React's commit phase checks `instanceof HTMLIFrameElement`, and the polyfill has no such class.
4. **A move is a remove plus a re-insert of the whole serialized subtree.** Node identity and focus survive only if the host defers forgetting removed nodes.
5. **Listeners and properties go through hooks we'd have to fill in ourselves**, for every element.

On the host, `DOMRemoteReceiver` is deprecated, so we'd write the applier ourselves anyway.

So we'd keep about 7,000 lines of dependency (about 4,270 in `@remote-dom/polyfill` and 2,690 in `@remote-dom/core`), patch five gaps around it, and still own the host side. The spike's logs also show how little of it the frameworks use: about 30 public DOM members. An in-house bridge for exactly that subset is estimated at about 1,450 lines.

The maintainer's preference is to own the stack and keep dependencies to a minimum. ADR 0006 already planned this as the replacement path; the spike shows it's cheaper to take now than to build on Remote DOM and replace it later.

## Decision

1. **We write our own render bridge, `isoloop-dom@1`, with no dependency.** It is small and covers exactly what the Preact and React adapters need. Remote DOM isn't used.

   Rules: `dom.own-bridge`

2. **The worker side is a DOM subset**, installed as `document` and the DOM globals only in isolates that have a surface. In a pooled worker there is still one document, with one render root per visual member ([ADR 0015](0015-visual-pools.md), 2026-11-09). It provides:
   - **Documents and nodes:** `document.createElement`, `createElementNS` (SVG namespace only), `createTextNode`; `Node`, `Element`, `HTMLElement`, `SVGElement`, `Text`.
   - **Tree reads:** `parentNode`, `firstChild`, `lastChild`, `nextSibling`, `childNodes`, `children`, `nodeType`, `nodeName`, `localName`, `tagName`, `namespaceURI`, `ownerDocument`, `nodeValue`, `textContent`, `data`.
   - **Tree writes:** `appendChild`, `insertBefore`, `removeChild`, `replaceChildren`, `append`, `remove`.
   - **Attributes:** `setAttribute`, `removeAttribute`, `getAttribute`, `attributes`.
   - **`style`:** property writes, `setProperty`, `removeProperty`, `cssText`, recorded as the `style` attribute.
   - **Synced properties:** `value`, `checked`, `selected`, plus `defaultValue`, `defaultChecked`, `name` and `type`, which map to attributes.
   - **Events:** `EventTarget` with `addEventListener`, `removeEventListener` and `dispatchEvent` (capture and bubble, inside the worker); `Event`. `isTrusted` is always `false` in the worker, including for events the host forwards: the worker can't forge it, and code that checks it must not treat forwarded input as trusted.
   - **`instanceof` classes:** `HTMLInputElement`, `HTMLTextAreaElement`, `HTMLSelectElement`, `HTMLIFrameElement`.

   Rules: `dom.dom-subset`, `dom.untrusted-events`

3. **Records keep ADR 0006's contracts.** A `patch` envelope carries `{ fmt: 'isoloop-dom@1', batch }`. A batch is an array of plain tuples, one per change, collected per microtask:
   - `insert(parentId, node, beforeId | null)`, where `node` is a new subtree;
   - `move(parentId, nodeId, beforeId | null)`, so an existing node moves in **one record**, without re-serializing it, and keeps its identity on the host;
   - `remove(nodeId)`, `text(nodeId, data)`, `attr(nodeId, name, value | null)`, `prop(nodeId, name, value)`;
   - `listen(nodeId, type, on)`, so listener registration travels as data. Functions never cross the boundary.

   Node ids are ours, assigned when a node is created. Records reference nodes and siblings by id, not by index.

   Both halves of the fmt ship in the host app's build: the worker starts from the app's `workers.isolateBootstrap`, which holds the worker half, and only then imports the isolate module. An isolate built and hosted separately (from a CDN, say) carries only its own code and adapter and renders into the `document` the bootstrap installed, so it can't bring a different fmt. That's why an exact fmt match ([ADR 0011](0011-dom-package.md), decision 8) is enough; a range is needed only if the bootstrap is ever loaded from the isolate's origin.

   Rules: `dom.records`, `dom.one-record-moves`, `dom.listen-records`, `dom.fmt-in-host-build`

4. **The host side** applies batches through the compositor only. It keeps `id → Node` and `Node → id` (`nodeFor`, `idFor`). Every tag, attribute and URL passes the component registry first (sanitising, I9). Host-owned inputs (design §4.6) decide whether a `prop` record for `value` or `checked` is applied.

   Rules: `dom.host-applies`, `dom.host-owned-inputs`

5. **Package layout:** `@isoloop/dom`, see [ADR 0011](0011-dom-package.md).

   Rules: `dom.package-entries`

6. **Done means the conformance suite passes** (M1 task 4b, `@isoloop/dom/testing` per [ADR 0011](0011-dom-package.md)) **with no known gaps**, and Preact and React render into the subset in a framework smoke test per adapter (M3).

   Rules: `dom.conformance-suite`

7. **It grows only on evidence.** A member is added when a conformance case, an adapter test or a real isolate needs it, and each addition comes with a test. `legacy-vdom` was deleted after M1; benchmarks compare against plain single-threaded DOM (design §9).

   Rules: `dom.grows-on-evidence`, `dom.legacy-vdom-removed`

### Amended in M3a (2026-11-07)

`isoloop-dom@1` is amended in place, not bumped to `@2`: nothing has been published, so no host or isolate speaks the old shape.

1. **Records** (point 3):
   - An `insert` subtree can hold a **comment**, `{ k: 'comment', id, data }`. `text(nodeId, data)` updates a comment's data as well as a text node's. Comments are inert on the host.
   - `prop(nodeId, name, value, force?)`: an optional fifth element, `true`, marks a **forced** value. The isolate sends it with `ctx.setValue(node, value, { force: true })`.
   - **Fragments** need no record. Inserting a `DocumentFragment` inserts its children in order, as `insert` (or `move`) records, and empties it.
2. **Host-owned inputs** (point 4): a forced `value` is applied even to a focused input, and the caret goes to its end. An unforced one still waits until the user leaves the input. Four-loops' D uses this to clear its note box after sending.
3. **The subset grew on evidence** (point 7). These additions came from the DOM usage logs and framework smoke tests run per major in M3a tasks 2 and 3:
   - **Event handler properties** (`onclick`, `oninput` and the rest) on elements and the document. Preact 10 lowercases an event name only if `'onclick' in el`, and React checks `'oninput' in document`.
   - **Selects:** `select.options` and `multiple`; `option.value`, `defaultSelected` and `disabled`. React's controlled `<select>` walks them.
   - **Documents:** `document.ownerDocument` (`null`), and a detached `document.head`. React 19 hoists `<title>`, `<meta>` and `<link>` into the head. The bridge doesn't render it; a `patch` names what landed there (`head`), and the kernel warns once in `dev`.
   - **`document.querySelector`, type selectors only** (`title`, `head > title`): what React 19 asks when it hoists a `<title>`. Anything else throws `NotSupportedError`. Real queries stay in group 2.
   - **Group 1** ([below](#beyond-the-frameworks)), as planned: `classList` (`DOMTokenList`), `dataset`, `id`, `getElementById`, `contains`, `DocumentFragment` and `Comment`.

   Reads the frameworks make of members the subset doesn't have, and handle being `undefined`, are listed with their reasons in `TOLERATED_MISSING` (`@isoloop/dom/testing`). Examples: `moveBefore` and `getRootNode`, used when present; `documentMode`, for old IE.

Rules: `dom.comment-records`, `dom.host-owned-inputs`, `dom.subset-additions`, `dom.head-not-rendered`, `dom.tolerated-missing`

### Frameworks and versions

- **v1 (0.1) supports plain JS, Preact `^10 || ^11` and React `^18 || ^19`.** The adapters declare those ranges as `peerDependencies`, so apps bring any release of a supported major.
- **CI proves each major.** The catalog pins one exact version per major (for example `react18: npm:react@18.3.1`, per [ADR 0009](0009-toolchain.md) rule 8), the adapter tests run once per major, and Dependabot moves each forward weekly. A release that calls a member we lack shows up as a red update PR, not on `main`.
- **Each major gets its own DOM usage log and smoke test,** because majors differ: React 19 hoists `<title>`, `<meta>` and `<link>` into `document.head`, which React 18 doesn't.
- **Solid and Svelte come after 0.1, Vue is a later evaluation**. All three compile markup to HTML strings, parse them once in a `<template>` and copy them with `cloneNode(true)` or `importNode`, so they need group 2's HTML parsing plus `cloneNode` first. *(Amended 2026-11-16: all three are planned after 0.1 in [M6](../plans/m6-adapters.md), with a Vue spike first; see [below](#amended-2026-11-16-adapters-after-01).)*
- **Web Components:** an isolate can render elements the **page** defines; the host creates them on the real DOM through the registry. Defining custom elements in the worker stays out.
- **Angular** stays out of scope (it needs a real DOM at runtime).

Rules: `dom.frameworks`, `dom.majors-in-ci`, `dom.no-worker-custom-elements`, `dom.no-angular`

### Amended 2026-11-16: adapters after 0.1

Decided in a roadmap grilling; planned as the [M6 initiative](../plans/m6-adapters.md).

1. **Vue, Svelte and Solid all come after 0.1,** in M6. Vue is no longer a later evaluation: it starts with a spike, because Vue's own renderer (`createRenderer` from `@vue/runtime-core`) can build on the worker's nodes without HTML parsing. If that route passes the adapter conformance suite, Vue comes first; otherwise it uses `@vue/runtime-dom` on the subset and waits for group 2 like the others. Svelte comes before Solid.
2. **Majors:** Vue `^3`, Svelte `^5` (runes; Svelte 4 isn't supported) and Solid `^1`, with Solid 2 added when it ships stable. The rules under *Frameworks and versions* apply unchanged. *(Amended 2026-12-09: Solid 2.0.0 went stable on 2026-11-17, so the Solid adapter covers `^1` and `^2`.)*
3. **Group 2's HTML parsing, `cloneNode` and `importNode` are built in M6** (epic M6b), because the frameworks need them, not only libraries. Point 7 still holds: each member comes with a conformance case.
4. **No change to the `isoloop-dom@1` format.** Parsing and cloning happen in the worker and send ordinary insert records; the parser is our own, forgiving and sized for well-formed compiler output. Anything that needs a new host record goes to a new ADR.
5. **Layout reads stay in group 3.** Vue's `<Transition>` and Svelte's transitions read layout and call `element.animate`. Missing members keep throwing `NotSupportedError`, with no fake values, and the docs list them on the "What Isoloop can't hide" page.

Rules: `dom.vue-adapter`, `dom.svelte-adapter`, `dom.solid-adapter`, `dom.html-parsing`, `dom.not-supported-throws`

### Amended 2026-11-24: `style` through the CSSOM

Decided for the 0.1.1 patch ([plan](../plans/0.1.1-patch.md), decision 10; [#357](https://github.com/isoloop/isoloop/issues/357)); grilled on 2026-11-24 (yes to all).

1. **The host applies a `style` attribute through the element's CSSOM,** `el.style.cssText = value`, never `setAttribute('style', …)`. One `cssText` write replaces the whole style, as the attribute did, so there's no per-property parsing on the host. That covers `attr` records and the attributes of an `insert`'s subtree. CSP's `style-src` governs a `style` attribute written as markup or with `setAttribute`, and doesn't govern CSSOM writes, so a page that shows a surface runs under `style-src 'self'` with no `'unsafe-inline'`.
2. **A `null` value still removes the attribute** (`removeAttribute('style')`), which CSP allows.
3. **The sanitising policy runs first, unchanged.** It sees the same tag, attribute name and value, and what it returns is what's written. A value the CSSOM can't parse drops those declarations, as the browser drops them from an attribute.
4. **The protocol is unchanged.** The worker still records `style` as one attribute (decision 2), so `isoloop-dom@1` and its records stay as they are, and a worker built on 0.1.0 renders the same on a 0.1.1 host.
5. **Host code of our own uses the CSSOM too.** The compositor sets `style.display` as a property, and the panel's own rendering goes through the same applier. `connectDevtools` wrote `style` on the page's elements (the panel's surface and fallback box) with `setAttribute`; that moved to `style.cssText` in the same change (#429). *(Corrected 2026-11-24: this point first said all of it already used the CSSOM.)*
6. **Tested in all three browsers under a strict policy:** an e2e page with `style-src 'self'` renders a surface whose isolate sets `style` both through `el.style` and as an attribute, checks the computed style, and fails on any `securitypolicyviolation` event. The hosting guide's policy table drops the `'unsafe-inline'` row for surfaces. The guide's production policy is `style-src 'self'` for every page, surfaces included. `devCsp()` in `@isoloop/vite` keeps `'unsafe-inline'` in `style-src`, because Vite's dev server injects imported CSS as `<style>` elements, and its TSDoc says so. The devtools panel is on the strict e2e page, so it's covered too.

Rules: `dom.style-cssom`

### Beyond the frameworks

Preact and React need only the list above, but the libraries apps use with them (charts, icons, tables, portals) call more. The rest of the DOM falls into three groups:

1. **Planned for M3: cheap, worker-only.** `classList`, `dataset`, `getElementById`, `contains`, `DocumentFragment` and comment nodes (one new record each). Pure tree logic over nodes the worker already has.
2. **Built when a library M3 picks needs it.** M3 chooses the dashboard's libraries up front and logs their DOM usage, as the spike did for Preact and React. What they call becomes conformance cases first, then code:
   - **Queries:** `querySelector`, `querySelectorAll`, `matches`, `closest`, with a selector subset (tag, class, id, attribute, descendant and child combinators, `:not`), not all of Selectors Level 4.
   - **HTML parsing:** `innerHTML`, `insertAdjacentHTML`, `<template>`, with a forgiving parser for well-formed markup, not the spec's full algorithm. The host's sanitiser still sees every resulting record.
   - **`MutationObserver`** in the worker, fed from the records we already collect.
   - **`cloneNode`** and `importNode`, which template-cloning frameworks need with HTML parsing.
3. **Out: synchronous answers only the page has.** `getBoundingClientRect`, `getComputedStyle`, sizes and offsets, `focus()` with an immediate `document.activeElement`, scrolling, selection and ranges, `contenteditable`. The worker has no layout, and libraries expect these synchronously. They stay asynchronous host calls (`measure`, `focus`, `scrollIntoView`). M5's `SharedArrayBuffer` channel may make some of them synchronous; that would be its own decision.

Also not built: namespaces other than HTML and SVG, custom elements and Shadow DOM in the worker, hydration and server rendering, and Remote DOM's `RemoteElement` and function proxying. Canvas arrives through `requestCanvas` as an `OffscreenCanvas`.

Rules: `dom.not-supported-throws`, `dom.html-parsing`

## Consequences

- **No rendering dependency.** The kernel depends on nothing but its own packages, and the wire format, ids, events and sanitising are ours end to end.
- **About 1,450 lines to write and maintain** instead of about 7,000 adopted lines plus patches. It's bounded by the list above and kept honest by the conformance suite.
- **Framework changes are our problem.** A Preact or React release that starts calling a member we lack fails the adapter smoke tests. We add that member; we don't wait for an upstream release.
- **Moves are cheap and keep identity,** which the keyed-reorder and focus case in the conformance suite checks.
- **Pools (M2c):** one worker installs one `document`. That doesn't change, so visual isolates still can't share a pooled worker until surfaces can be scoped per isolate.
- **M1 task 5 grows** from wrapping Remote DOM to building the subset. It stays one task, and splits if it takes more than two evenings.

## Alternatives considered

- **Remote DOM as decided in ADR 0006:** it works (all three gate questions came back "yes"), but means about 7,000 adopted lines, five gaps to patch, a deprecated receiver, and the replacement project still ahead of us.
- **Remote DOM's polyfill only, with our own records:** removes the receiver question but keeps the largest part of the dependency (about 4,270 lines) and the `style`, property and class gaps.
- **Extend `legacy-vdom` with keyed diffing:** no DOM in the worker, but frameworks render into a DOM, so every adapter would need its own virtual-DOM reconciler. That's more code than the subset.

Rules: `dom.no-vdom-reconciler`

