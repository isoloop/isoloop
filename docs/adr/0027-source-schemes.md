# ADR 0027: Source schemes, and Module Federation remotes as isolates

- **Status:** Accepted 2026-12-02 (proposed the same day), from a grilling with the maintainer (Q1–Q13, yes to all), with `0.3.0` as the release for this and for the editor, decided the same day. Amended 2026-12-07, from a review of the first implementation (isoloop#604) and a grilling with the maintainer (Q1, yes): which `src` values load as URLs, and case (point 12). Amended again 2026-12-07, from a review of `@isoloop/federation` (isoloop#608) and the maintainer's grilling (Q17–Q22, yes to all): the ESM check, shared modules, the unprovided-module warning and the feed's `detail` (point 13). Amended a third time 2026-12-07, after an independent review and the maintainer's grilling (Q27–Q30, yes to all, then refined by Q32 to Q37): the scheme-name pattern, and which copy of a shared module a remote uses (point 14). Amended a fourth time 2026-12-25, from isoloop#777 and the maintainer's decision to correct the texts and the messages, and leave which copy a remote uses as it is: how load order decides which copy a remote uses, and what the loader's messages claim (point 15).
- **Date:** 2026-12-02
- **Plan:** [M9 Large-file editor](../plans/m9-large-file-editor.md), decisions 1 to 3 and 16. Ships in `0.3.0` as `@experimental` ([releases](../plans/roadmap.md#releases)), and the editor's first tag ships on `0.3.0` with `mf:` from the start; the app's own bootstrap stays as the example in its README of loading a remote without the scheme.
- **Touches:** [ADR 0001](0001-one-worker-per-isolate.md) (a pool's members share a worker, so they share its loader), [ADR 0012](0012-isolates-built-apart.md) (isolates built apart from the host; the `requires` stamp), [ADR 0016](0016-fewer-messages-per-record.md) (point 6: the bootstrap ships with the host), [ADR 0020](0020-inspection-feed.md) (decision 7: the feed only grows). Replaces the "pluggable `resolveRemote` hook" sketched in the [system design](../design/system-design.md) §4.2.

## Context

A manifest's `src` is a URL today. The host's loader resolves it against the page (`new URL(src, document.baseURI)` in `packages/host/src/kernel/loader.ts`), and the worker's bootstrap runs `import(init.src)` (`packages/runtime/src/bootstrap.ts`).

Teams that combine parts with Module Federation load them with the federation runtime, not by URL. The [first M9 spike](../plans/m9-spike.md) ran Module Federation remotes inside Isoloop workers on Chromium, Firefox and WebKit, with remotes built by the Vite plugin and by Rsbuild, and found:

- **An exposed module can't be resolved to a URL on the host.** The remote's `init` has to run with a share scope first; then `get('<expose>')` returns a factory. That work happens where the federation instance lives, in the worker.
- **Someone has to provide the shared modules in the worker.** Without that, the first remote's own copy of React is downloaded and used.
- **One federation instance per worker** is enough, and pool members can share it.
- **Only ESM entries work in a worker.** A `var` entry fails with the runtime's `document.getElementsByTagName is not a function`, because the worker's DOM subset makes the runtime think it's on a page.
- **Errors name the wrong thing.** A failed load reports the bootstrap's URL and `#RUNTIME-008`, not the remote.
- **`requires` passes through.** The definition comes from the remote's build, which is the stamp ADR 0012 checks.

The system design sketched a `resolveRemote` hook in the host's loader. That can't work alone, by the first finding.

The forces:

- **Core shouldn't know about Module Federation.** It's one way to load code; an import map or a checker for signed bundles are others.
- **We own the stack.** A dependency sits behind an interface of our own, with conformance tests.
- **Isolate code shouldn't change.** A remote's `./X.isolate` is an ordinary `defineIsolate` module.
- **New API starts `@experimental`** ([ADR 0019](0019-versioning-and-releases.md)).

## Decision

### 1. A `src` may name a source scheme

A manifest `src` of the form `<scheme>:<rest>`, where `<scheme>` is registered in `KernelConfig.sources`, is resolved by that scheme instead of as a URL. Each scheme gives a **loader module** (a URL) and plain data. Core knows nothing about Module Federation: `mf` is one scheme, provided by a package.

Rules: `source.scheme-src`, `source.core-generic`

### 2. Scheme names

A scheme name is lowercase letters, digits and `-`. `http`, `https`, `blob`, `data`, `file` and `isoloop` are reserved: `createKernel` rejects them in `sources` with `invalid_config`. A `src` whose scheme isn't registered, and isn't a URL scheme, makes `spawn` throw `invalid_manifest`, naming the scheme. Point 12 says what counts as a URL scheme.

Rules: `source.scheme-names`, `source.unknown-scheme`

### 3. The worker loads through the scheme's loader module

The host's loader passes such a `src` through as written and sends the scheme's loader URL and data with `init`. The bootstrap imports the loader module and calls its `load(rest, data)`, which returns the isolate module, in place of `import(src)`. The data must survive structured clone, so it carries no functions. A pool's worker imports each loader module once, and its members share it.

Rules: `source.loader-module`, `source.loader-data-plain`

### 4. A failed load is the load failure that exists today

A loader that throws or rejects fails the isolate the way a failed `import(src)` does, with the same supervision and no new kernel event. Its message should name what failed in the scheme's own terms.

Rules: `source.load-failure`

### 5. `@isoloop/federation` provides the `mf` scheme

- **On the host:** `mfSource({ loader, remotes })` returns the scheme's config: the loader module's URL and `remotes`, each with its `entry` URL. Under `@isoloop/vite`, `import mfLoader from './mf-loader?isolate'` gives the loader module's URL; with another bundler, the app passes it.
- **In the worker:** the app writes its own loader entry with `defineMfLoader({ shared })`, giving the shared modules (`react: () => import('react')`, and so on), and its bundler builds it as a worker module. The package's docs list what a React isolate needs (`react`, `react-dom`, `react-dom/client`, `react/jsx-runtime`) and what a Preact one needs. A shared module the loader doesn't provide comes from the first remote that has it, with a dev warning naming the module and the remote. Amended 2026-12-25: it comes from a remote that has it, not always the first ([point 15](#15-amended-2026-12-25-load-order-and-what-the-messages-claim)).
- **`src`:** `mf:<remote>/<expose>`, for example `mf:editor/Editor.isolate`.

Rules: `source.mf-package`, `source.mf-shared-in-loader`

### 6. One federation instance per worker

The `mf` loader creates one federation instance per worker, on its first load. A pool's members share it and its shared modules; two members from one remote share one `init`. A restarted isolate on its own worker starts a new instance, and the entry loads again, from the HTTP cache.

Rules: `source.mf-instance-per-worker`

### 7. ESM entries only, and errors that name the remote

The `mf` loader refuses a remote whose entry isn't ESM before loading it, with a message that names the remote and says to build it with an ESM entry (`library: { type: 'module' }`). A failed load names the remote, the expose and the entry URL.

Rules: `source.mf-esm-only`, `source.mf-errors-name-remote`

### 8. Isolates only

`@isoloop/federation` loads remotes into isolates. On the main thread, apps use the federation runtime's own `loadRemote`, as they do without Isoloop.

Clarified 2026-12-23: "isolates only" is about the `mf:` scheme. `createRemoteLoader` (point 9) is exported for code of your own in a worker, and isn't blocked on a page.

Rules: `source.mf-isolates-only`

### 9. The federation runtime behind our own interface

`@module-federation/runtime` is a pinned dependency of `@isoloop/federation`, not a peer. The package wraps it in `createRemoteLoader({ remotes, shared })` with `load('<remote>/<expose>')`, and a conformance suite runs against a fake remote and against real remotes built with the Vite plugin and with Rsbuild, in Chromium, Firefox and WebKit. Dependabot's bumps of the runtime must pass the suite.

Rules: `source.mf-runtime-wrapped`

### 10. New host API, not a seam change

Isolate code doesn't change. What changes is the host's config (`sources`) and the `init` message between the host and its own bootstrap, which ship together (ADR 0016, point 6). So isolates built with an older version load through a scheme unchanged. `KernelConfig.sources` and `@isoloop/federation` ship in `0.3.0` as `@experimental`.

Rules: `source.not-seam`, `source.experimental`

### 11. The inspection feed shows the source

An isolate's snapshot keeps `src` as written. The inspection feed gains `source: { scheme, detail }` for an isolate loaded through a scheme; for `mf`, `detail` is the remote's entry URL. The devtools panel shows it in the isolate's row. This adds to the feed under ADR 0020's decision 7.

Rules: `source.inspect-source`

### 12. Amended 2026-12-07: when a `src` loads as a URL

From a review of the first implementation (isoloop#604) and the maintainer's grilling (Q1, yes).

A `src` loads as a URL when its scheme is one of `http`, `https`, `blob`, `data` or `file`, matched case-insensitively, or when it's written `<scheme>://`. A registered scheme name wins over the URL reading. Registered names are case-sensitive and lowercase only, so `MF:x` is unknown. A `src` with any other scheme and no `//`, such as `mff:x`, makes `spawn` throw `invalid_manifest` synchronously, naming the scheme.

Every `src` that loaded before still loads, so no codemod is needed: `chrome-extension://…` and the five URL schemes work as they did. What changes is that a typo such as `mff:x` fails at `spawn`, not as a failed import in the worker.

Rules: `source.unknown-scheme` (amended), `source.scheme-names` (amended)

### 13. Amended 2026-12-07: the ESM check, shared modules, the warning and `detail`

From a review of `@isoloop/federation` (isoloop#608) and the maintainer's grilling (Q17–Q22, yes to all). It refines points 5, 7 and 11.

1. **The ESM check (point 7).** A module's format can't be known without fetching it, so the loader imports the entry and checks that it has `init` and `get`. It refuses a non-ESM entry before the federation runtime uses it, which is when the runtime's `document.getElementsByTagName` error would otherwise appear. A `var` entry is run by the import before the refusal.
2. **Shared modules (point 5).** Each module the loader provides is `{ version, import }`, with the version written by the app, such as `import { version } from 'preact/package.json'`. Without the real version a remote's own copy wins, so the bare `react: () => import('react')` sketched in point 5 shares nothing. Subpaths may carry their own versions.
3. **A mismatch is reported.** The loader warns when the share scope holds another version of a module it provides, naming both versions. Amended 2026-12-25: it warns when a remote's build shares another version ([point 15](#15-amended-2026-12-25-load-order-and-what-the-messages-claim)).
4. **An equal version uses the loader's copy.** The loader registers its modules with the runtime's `loaded-first` strategy, so at an equal version the loader's copy wins and a remote's same-version copy never replaces it. The conformance suite guards this on every runtime bump. The loader registers its modules as singletons, and there is no `singleton` option.
5. **A module the loader doesn't provide (point 5).** The warning that names the module and the remote is information, not a dev-only warning. It fires in every build, once per module per worker, since a duplicated module costs as much in production. A `warn` option redirects or silences it. Clarified 2026-12-23: when two loads overlap, the loader can't tell which remote brought a module, so its messages say "a remote". Amended 2026-12-25: the messages are once per module per loader, and name remotes from their builds' own lists, so overlapping loads no longer matter ([point 15](#15-amended-2026-12-25-load-order-and-what-the-messages-claim)).
6. **`detail` (point 11).** `SourceScheme` gains an optional `detail(rest)` hook that runs on the page (`@experimental`). The feed's `source.detail` is its result, and falls back to `rest` without it. `mfSource` supplies the remote's entry URL.

Rules: `source.mf-esm-only`, `source.mf-shared-in-loader`, `source.inspect-source` (all amended)

### 14. Amended 2026-12-07: scheme names and shared copies

After an independent review and the maintainer's grilling (Q27–Q30, yes to all, then refined by Q32 to Q37 after re-checks). It amends point 2 and refines and corrects point 13.

1. **Scheme names (point 2).** A scheme name matches `/^[a-z][a-z0-9-]*$/`: a lowercase letter first, then lowercase letters, digits and `-`. `createKernel` throws `invalid_config` for any other name. The feature is unreleased, so no codemod is needed.
2. **A subpath gets the version the remote's bundler records (point 13.2).** For a shared subpath such as `preact/hooks`, give the version the remote's bundler records. Vite records the package root's version; Rsbuild records the subpath's own `package.json` version when it has one, and the root's when it has none; a `version` set in the remote's share config overrides it. Tests pin both readings and both overrides, including a subpath `package.json` with no version (preact 11's shape).
3. **Which copy a remote uses (point 13.4).** A remote that shares the module as a singleton uses the loader's copy of it when the loader's version is equal to or newer than the remote's own bundled copy. Otherwise the remote keeps its own, and the worker holds two copies. The remote's `requiredVersion` range alone isn't the trigger. For a remote that doesn't share the module as a singleton: with the loader's version equal to the remote's, both Vite and Rsbuild take the loader's copy; within the remote's range, Rsbuild takes the loader's copy and Vite keeps its own; above the range, both keep their own (measured with fixtures built as `singleton: false` against a range of `^1.0.0`). Fixtures pin each case. Amended 2026-12-25: this item holds for the first remote loaded in a worker, and a worker doesn't always hold two ([point 15](#15-amended-2026-12-25-load-order-and-what-the-messages-claim)).
4. **Singletons (correcting point 13.4).** Registering the loader's modules as singletons has no effect on remotes: each remote's own share config decides. The loader doesn't claim singleton behaviour for them.

Rules: `source.scheme-names`, `source.mf-shared-in-loader` (both amended)

### 15. Amended 2026-12-25: load order, and what the messages claim

From isoloop#777 and the maintainer's decision, after runs with two remotes in one worker on Chromium, Firefox and WebKit. It amends point 5, point 13 (items 3 and 5), point 14 (item 3) and two lines of the Consequences. Which copy a remote uses doesn't change.

1. **The version rule is for the first remote in a worker.** Point 14, item 3, says which copy the first remote loaded in a worker uses. For a later remote, a copy that's already loaded can win over the versions:
   - Once the loader's copy is loaded, a later remote that shares the module as a singleton uses it, even when its own is newer.
   - Once a singleton remote's own copy is loaded, a later singleton remote uses that copy, even when the loader's is equal to or newer than its own. One exception was measured: an Rsbuild remote whose copy is newer than an earlier Vite remote's uses its own.
   - In the other cases there is no simple rule: a remote that doesn't share the module as a singleton, loaded earlier or later, and two remotes that load at the same moment.

   The remotes' own federation runtime decides this, and the package doesn't change it. Tests load two remotes in one pool, one after the other in both orders, and pin the first two cases. They don't pin two singleton remotes that load at the same moment, because that result varies between runs.
2. **A remote that keeps its own copy doesn't always make two.** The loader calls a module's `import` only when a remote takes its copy, so a worker whose only remote keeps its own holds one, unless the loader entry also imports the module statically. In the other direction, some builds with `@module-federation/vite` run the remote's own copy even when the remote uses the loader's, at equal versions too. The guide lists them.
3. **The messages say what each remote's build shares, not which copy it uses.** Each federation runtime in a worker keeps the list its build gave it: the build's name, and the modules it shares with their versions. The loader reads those lists, and no longer works out from a load which remote brought a version. When a message prints, it names each build in the worker that shares another version of a module the loader provides, or a module it doesn't provide. A module shared with `import: false` brings no copy, so it isn't counted. A container built without a federation runtime has no list, so a message can call it only "a remote", and can leave it out: when one of the lists has the same version, or when only another loader loaded it. No message says which copy a remote uses, because the loader can't always know, or gives a count of copies. Each loader prints once per module, so a worker with two loaders can get two messages about one module.
4. **A module the loader doesn't provide comes from a remote that has it, not always the first.** A later remote uses the copy that's already there or its own, as the federation runtimes decide. This corrects point 5.

Rules: `source.mf-shared-in-loader`, `source.mf-instance-per-worker` (both amended)

## Consequences

**Good:**

- Teams keep their Module Federation remotes and run any of them as an isolate by changing one manifest field.
- Core gains one small, general mechanism, with no dependency on Module Federation.
- Shared modules are downloaded once per page, and a pool's members can share one copy (point 15).
- Load errors name the remote, the expose and the entry.

**Costs, each with what limits it:**

- **A shared module is held in each worker that uses it,** not once per page: the first spike measured about 2.1 MB of heap per worker against 1.3 MB for a plain isolate. *Limited by* pools, whose members share one instance (point 6), and by the write-ups reporting the figure.
- **The app writes a loader entry** listing its shared modules. *Limited by* the documented lists for React and Preact, and the dev warning for a missing one (point 5).
- **Only ESM entries.** Teams on a `var` entry rebuild their remote. *Limited by* the refusal message saying how (point 7).
- **A pinned dependency we don't control.** *Limited by* our interface and the conformance suite gating every bump (point 9).
- **The CSP needs more.** The remotes' origins go in `script-src` and `connect-src`, and in `worker-src` for Firefox's checks on a worker's static imports (isoloop#470). A worker doesn't get the page's meta CSP, so the policy is a header. Hosts that can't send headers, such as GitHub Pages, run the workers without a policy. *Limited by* the guide giving the exact policy.
- **Experimental.** The runtime's worker support is recent. *Limited by* `@experimental` on both the config and the package.

## Alternatives considered

- **A `resolveRemote` hook in the host's loader** (the system design's sketch). An exposed module can't be resolved to a URL on the host, so it can't work alone. Not taken.
- **A hook named for Module Federation in core.** It would tie core to one loader and its terms. Not taken; source schemes are general.
- **Shared modules from config.** Config travels in `init` and can't carry functions. Not taken; they come from the app's loader entry.
- **`@module-federation/runtime` as a peer dependency.** The app would pick the version, and our suite would test a different one than the app runs. Not taken.
- **A main-thread helper in `@isoloop/federation`.** The runtime's `loadRemote` already does it. Not taken.
- **`0.2.0` if ready, otherwise `0.3.0`** (M9's first plan), with the editor on `0.2.0` and its own bootstrap first. The maintainer chose `0.3.0` for both, so `0.2.0` carries only M8 Watchers W1 and its issues, and the editor ships once, on `mf:`.

Rules: `source.no-host-resolve`, `source.no-config-shared`, `source.no-peer-runtime`
