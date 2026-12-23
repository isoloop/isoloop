# isoloop

## 0.3.0-next.5

### Patch Changes

- Updated dependencies [dd0863a]
- Updated dependencies [a5f55fd]
- Updated dependencies [5a7d249]
- Updated dependencies [6850c30]
  - @isoloop/protocol@0.3.0-next.5
  - @isoloop/bus@0.3.0-next.5

## 0.3.0-next.4

### Patch Changes

- Updated dependencies [8584986]
- Updated dependencies [e41ea0c]
- Updated dependencies [b14aa12]
- Updated dependencies [5039d68]
- Updated dependencies [6bc938f]
- Updated dependencies [6262d3e]
  - @isoloop/bus@0.3.0-next.4
  - @isoloop/protocol@0.3.0-next.4

## 0.3.0-next.3

### Patch Changes

- @isoloop/bus@0.3.0-next.3
  - @isoloop/protocol@0.3.0-next.3

## 0.3.0-next.2

### Patch Changes

- Updated dependencies [b9f6908]
- Updated dependencies [91d2b9a]
- Updated dependencies [0258a50]
- Updated dependencies [cfda389]
- Updated dependencies [bbe01a6]
- Updated dependencies [022c1e3]
- Updated dependencies [bcb34ba]
- Updated dependencies [7c74e8e]
- Updated dependencies [6c985e0]
  - @isoloop/protocol@0.3.0-next.2
  - @isoloop/bus@0.3.0-next.2

## 0.3.0-next.1

### Patch Changes

- Updated dependencies [1dd1d0a]
- Updated dependencies [7b5d631]
- Updated dependencies [55ee397]
  - @isoloop/bus@0.3.0-next.1
  - @isoloop/protocol@0.3.0-next.1

## 0.3.0-next.0

### Patch Changes

- Updated dependencies
  - @isoloop/protocol@0.3.0-next.0
  - @isoloop/bus@0.3.0-next.0

## 0.2.0

### Minor Changes

- 2e45657: Adds `isoloop migrate [version]`, which rewrites a project's source for an Isoloop release that changed an API. It starts from the installed `@isoloop/*` version (or `--from`) and runs each release's step up to the target, by default the newest the CLI knows. It prints the changes as a diff and writes nothing unless `--write` is given. It changes only the code it rewrites, so formatting and comments stay, and code it can't rewrite safely gets a `// isoloop-migrate:` comment. See [Upgrading](https://isoloop.dev/docs/getting-started/#upgrading).
- d452be7: breaking: `ctx.bus.publish` and `kernel.publish` take the value first and the key in an options object, like `request`, `reply` and `usePublish`: `publish(topic, value, { key? })` instead of `publish(topic, { value, key? })`. `npx isoloop@latest migrate` rewrites the calls it can prove are Isoloop's and marks the ones it can't with a `// isoloop-migrate:` comment; see [From 0.1 to 0.2](https://isoloop.dev/docs/getting-started/#from-01-to-02). An isolate built apart and stamped below 0.2 by `defineIsolate` still gets the old `ctx.bus.publish(topic, { value, key? })` in 0.2, deprecated, with a warning on its first call when the kernel has `dev: true`. `kernel.publish` changes at once. The record on the bus is unchanged.
- 208e22c: breaking: `supervisor.healthyAfterMs` is the healthy run, from `ready` to the last heartbeat, that clears the count of short runs. `supervisor.withinMs` is now only the sliding window that counts restarts; before, it was both. `npx isoloop@latest migrate` sets `healthyAfterMs` to your `withinMs`; see [From 0.1 to 0.2](https://isoloop.dev/docs/getting-started/#from-01-to-02).
  
  The default is 60 000 ms, so an app that sets neither behaves as before. An app that set only `withinMs` would now get a 60 000 ms healthy run instead: run `npx isoloop@latest migrate 0.2 --from 0.1 --write`, which sets `healthyAfterMs` to the same expression beside `withinMs` in a `createKernel` config and flags with `// isoloop-migrate:` the configs it can't rewrite ([the codemod](https://github.com/isoloop/isoloop/blob/main/packages/cli/src/migrate/0.2/healthy-after-ms.ts), [the options](https://github.com/isoloop/isoloop/blob/main/docs/guide/supervision.md#configuring-it)).
  
  Any value other than a positive integer makes `createKernel` throw `invalid_config`. The bus worker follows it too, and `isolate:failed`'s message quotes it when the short-run limit is met.

### Patch Changes

- bdcb8f1: The `isoloop` CLI now runs on Node 24 LTS: its `engines` is `>=24`, where it was `>=26`. `contracts export`, `skill add` and `mcp` were tested on Node 24.22.
- 57904d8: `isoloop migrate` to 0.2 now rewrites a `publish` whose second argument is a conditional between two records with the same value (`k === undefined ? { value } : { key: k, value }` becomes `value, k === undefined ? {} : { key: k }`) and marks one it can't rewrite. It treats a receiver ending in `#kernel` or `#bus` (`this.#kernel`) as Isoloop's, and marks a call on a receiver it can't name, such as `this.#k`, instead of leaving it as it is. A value over several lines keeps its indentation when the `value:` wrapper goes.
- 750b11c: `isoloop migrate` to 0.2 now keeps the comments of a `publish` record it takes apart: a comment on `key` goes into the new options, one on `value` stays beside the value, and any other goes above the call. It lays out the new arguments the way oxfmt and Prettier do, at the width and indent of the nearest formatter config, so a formatted file stays formatted: arguments already one per line stay that way, a call that no longer fits gets its arguments one per line or its options hugged, and a member chain that now fits goes back on one line.
- b064380: `isoloop migrate 0.2` now rewrites a local interface or type whose `publish` member has the 0.1 shape, `publish(topic, r: { key?, value })`, to `publish(topic, value, opts?: { key? })` when its topic is a `TopicRef` or the file rewrote an Isoloop call, and marks it to check by hand otherwise. It no longer marks `publish` calls whose topic is a string or template literal, or calls on a receiver it can't name whose record has fields besides `value` and `key`: neither can be Isoloop's.
- Updated dependencies [8fedffd]
- Updated dependencies [d452be7]
- Updated dependencies [78ebf7f]
- Updated dependencies [2fb0e40]
- Updated dependencies [659eefa]
- Updated dependencies [de19016]
- Updated dependencies [f96ad9b]
- Updated dependencies [05e956c]
  - @isoloop/bus@0.2.0
  - @isoloop/protocol@0.2.0

## 0.2.0-next.2

### Patch Changes

- b064380: `isoloop migrate 0.2` now rewrites a local interface or type whose `publish` member has the 0.1 shape, `publish(topic, r: { key?, value })`, to `publish(topic, value, opts?: { key? })` when its topic is a `TopicRef` or the file rewrote an Isoloop call, and marks it to check by hand otherwise. It no longer marks `publish` calls whose topic is a string or template literal, or calls on a receiver it can't name whose record has fields besides `value` and `key`: neither can be Isoloop's.
- @isoloop/bus@0.2.0-next.2
  - @isoloop/protocol@0.2.0-next.2

## 0.2.0-next.1

### Patch Changes

- @isoloop/bus@0.2.0-next.1
  - @isoloop/protocol@0.2.0-next.1

## 0.2.0-next.0

### Minor Changes

- 2e45657: Adds `isoloop migrate [version]`, which rewrites a project's source for an Isoloop release that changed an API. It starts from the installed `@isoloop/*` version (or `--from`) and runs each release's step up to the target, by default the newest the CLI knows. It prints the changes as a diff and writes nothing unless `--write` is given. It changes only the code it rewrites, so formatting and comments stay, and code it can't rewrite safely gets a `// isoloop-migrate:` comment. See [Upgrading](https://isoloop.dev/docs/getting-started/#upgrading).
- d452be7: breaking: `ctx.bus.publish` and `kernel.publish` take the value first and the key in an options object, like `request`, `reply` and `usePublish`: `publish(topic, value, { key? })` instead of `publish(topic, { value, key? })`. `npx isoloop@latest migrate` rewrites the calls it can prove are Isoloop's and marks the ones it can't with a `// isoloop-migrate:` comment; see [From 0.1 to 0.2](https://isoloop.dev/docs/getting-started/#from-01-to-02). An isolate built apart and stamped below 0.2 by `defineIsolate` still gets the old `ctx.bus.publish(topic, { value, key? })` in 0.2, deprecated, with a warning on its first call when the kernel has `dev: true`. `kernel.publish` changes at once. The record on the bus is unchanged.
- 208e22c: breaking: `supervisor.healthyAfterMs` is the healthy run, from `ready` to the last heartbeat, that clears the count of short runs. `supervisor.withinMs` is now only the sliding window that counts restarts; before, it was both. `npx isoloop@latest migrate` sets `healthyAfterMs` to your `withinMs`; see [From 0.1 to 0.2](https://isoloop.dev/docs/getting-started/#from-01-to-02).
  
  The default is 60 000 ms, so an app that sets neither behaves as before. An app that set only `withinMs` would now get a 60 000 ms healthy run instead: run `npx isoloop@latest migrate 0.2 --from 0.1 --write`, which sets `healthyAfterMs` to the same expression beside `withinMs` in a `createKernel` config and flags with `// isoloop-migrate:` the configs it can't rewrite ([the codemod](https://github.com/isoloop/isoloop/blob/main/packages/cli/src/migrate/0.2/healthy-after-ms.ts), [the options](https://github.com/isoloop/isoloop/blob/main/docs/guide/supervision.md#configuring-it)).
  
  Any value other than a positive integer makes `createKernel` throw `invalid_config`. The bus worker follows it too, and `isolate:failed`'s message quotes it when the short-run limit is met.

### Patch Changes

- bdcb8f1: The `isoloop` CLI now runs on Node 24 LTS: its `engines` is `>=24`, where it was `>=26`. `contracts export`, `skill add` and `mcp` were tested on Node 24.22.
- 57904d8: `isoloop migrate` to 0.2 now rewrites a `publish` whose second argument is a conditional between two records with the same value (`k === undefined ? { value } : { key: k, value }` becomes `value, k === undefined ? {} : { key: k }`) and marks one it can't rewrite. It treats a receiver ending in `#kernel` or `#bus` (`this.#kernel`) as Isoloop's, and marks a call on a receiver it can't name, such as `this.#k`, instead of leaving it as it is. A value over several lines keeps its indentation when the `value:` wrapper goes.
- 750b11c: `isoloop migrate` to 0.2 now keeps the comments of a `publish` record it takes apart: a comment on `key` goes into the new options, one on `value` stays beside the value, and any other goes above the call. It lays out the new arguments the way oxfmt and Prettier do, at the width and indent of the nearest formatter config, so a formatted file stays formatted: arguments already one per line stay that way, a call that no longer fits gets its arguments one per line or its options hugged, and a member chain that now fits goes back on one line.
- Updated dependencies [8fedffd]
- Updated dependencies [d452be7]
- Updated dependencies [78ebf7f]
- Updated dependencies [2fb0e40]
- Updated dependencies [659eefa]
- Updated dependencies [de19016]
- Updated dependencies [f96ad9b]
- Updated dependencies [05e956c]
  - @isoloop/bus@0.2.0-next.0
  - @isoloop/protocol@0.2.0-next.0

## 0.1.0

The first release of the `isoloop` command line.

- **`isoloop contracts export`:** your contracts as JSON Schema.
- **`isoloop mcp`:** the dev MCP server, so a coding agent can inspect your running app (experimental).
- **`isoloop skill add`:** adds the "build with Isoloop" agent skill to your project.

The changes made during the previews are in the `0.1.0-next.N` sections below.

## 0.1.0-next.12

### Minor Changes

- 0c1d9c4: The CLI ships the "build with Isoloop" agent skill, and `isoloop skill add` copies it into `.claude/skills/build-with-isoloop/`, or into the folder given with `--dir`. A copy that differs is kept unless `--force` is given. The package has a README.

### Patch Changes

- 2788228: The docs of `lagMs` say what it measures: how late the last beat fired. A blocked worker sends no beat, so it keeps the last beat's value during the block; read `state` and the time since the last beat to see a block in progress. The `isoloop_isolates` tool description says so too.
- 3afc5f8: Each package's homepage on npm is its page on isoloop.dev, and each has search keywords. The public packages' npm descriptions say that they're Isoloop's and what each one does.
- Updated dependencies [2788228]
- Updated dependencies [3afc5f8]
- Updated dependencies [03d13ef]
  - @isoloop/protocol@0.1.0-next.12
  - @isoloop/bus@0.1.0-next.12

## 0.1.0-next.11

### Patch Changes

- Updated dependencies [4e670e2]
- Updated dependencies [f973a86]
  - @isoloop/bus@0.1.0-next.11
  - @isoloop/protocol@0.1.0-next.11

## 0.1.0-next.10

### Patch Changes

- Updated dependencies [e9b3d2b]
- Updated dependencies [b303cb3]
- Updated dependencies [799ca7e]
  - @isoloop/bus@0.1.0-next.10
  - @isoloop/protocol@0.1.0-next.10

## 0.1.0-next.9

### Patch Changes

- Updated dependencies [e5f3377]
- Updated dependencies [5793b1a]
- Updated dependencies [18972a8]
  - @isoloop/bus@0.1.0-next.9
  - @isoloop/protocol@0.1.0-next.9

## 0.1.0-next.8

### Patch Changes

- @isoloop/bus@0.1.0-next.8
  - @isoloop/protocol@0.1.0-next.8

## 0.1.0-next.7

### Patch Changes

- Updated dependencies [3c354e8]
  - @isoloop/bus@0.1.0-next.7
  - @isoloop/protocol@0.1.0-next.7

## 0.1.0-next.6

### Minor Changes

- 8e04ddf: The dev MCP gains `isoloop_tap { topics, ms?, max? }`, a read: a live sample of the records published to some topics, for `ms` (3 s by default, at most 10 s), stopping early at `max` records (at most 100). It returns `{ records, skipped, ms }`: like the devtools panel's log, a tap gets at most 50 records a second, and `skipped` is how many the bus left out over that, reported once a second, so the last second's count can be missing. `connectDevMCP` answers it with `inspector.tap()` and its `onSkipped`, and ends the tap at `ms`, at `max`, or when the agent cancels or the page disconnects. `isoloop_records` still reads what a topic retains.

### Patch Changes

- Updated dependencies [8e04ddf]
  - @isoloop/protocol@0.1.0-next.6
  - @isoloop/bus@0.1.0-next.6

## 0.1.0-next.5

### Patch Changes

- @isoloop/bus@0.1.0-next.5
  - @isoloop/protocol@0.1.0-next.5

## 0.1.0-next.4

### Patch Changes

- @isoloop/bus@0.1.0-next.4
  - @isoloop/protocol@0.1.0-next.4

## 0.1.0-next.3

### Minor Changes

- 8adb14b: New: the `isoloop` command line, with `isoloop contracts export <module> [--out file]` ([ADR 0003](https://github.com/isoloop/isoloop/blob/main/docs/adr/0003-schema-format-standard-schema.md), decision 21). It loads a contracts module (its default export made by `contracts()`; a `.ts` module works on Node ≥ 26) and prints one JSON document with JSON Schema (draft 2020-12) for every topic, made through Standard JSON Schema (Zod ≥ 4.2): `schema`, or `input` and `output` when they differ, the same for `reply`, and the topic's `tool` annotations ([ADR 0018](https://github.com/isoloop/isoloop/blob/main/docs/adr/0018-tools-for-agents.md)). An `unchecked()` schema exports as `{}`, is listed under `unchecked` and warns. A schema without Standard JSON Schema, or one its converter can't express, is reported per topic, nothing is written and the exit code is 1.
- 235d488: New: the dev MCP's own tools (M4a decision 12). `isoloop mcp` now offers, on any page that passes a kernel with `inspect()`:
  
  - reads, always: `isoloop_isolates` (state, pool, lag, time since the last beat, restarts, crash reason, busy time, compositor figures; and the pools), `isoloop_topics` (the bus's state and restart count, each topic's rates, head offset and retained count, each subscription's lag and credit, rejected publishes), `isoloop_records` (a topic's last records, at most 100, as 2 KB previews) and `isoloop_events` (the kernel's recent events, at most 200, each with how long ago it happened), all from `kernel.inspect()` ([ADR 0020](https://github.com/isoloop/isoloop/blob/main/docs/adr/0020-inspection-feed.md));
  - with `--allow-write` only: `isoloop_restart`, `isoloop_kill`, `isoloop_block` (at most 10 s), `isoloop_publish` and `isoloop_request` (any requestable topic, with `via: 'mcp'`). Without the flag they aren't listed.
  
  Every tool takes an optional `page`; the default is the newest page that can answer. The `isoloop_` tool names are reserved: an app tool with one of them isn't listed (topic names can't collide in practice, since they're dotted like `markets.quote.v1`). `connectDevMCP` (`@experimental`) answers these through `kernel.inspect()`, opened on the first call and closed on disconnect, and still accepts a kernel without `inspect()` (it then offers only the app's tools).
- ffb3ef3: New: `isoloop mcp`, the dev MCP server ([ADR 0018](https://github.com/isoloop/isoloop/blob/main/docs/adr/0018-tools-for-agents.md), decision 8). An agent runs it over stdio (`claude mcp add isoloop -- npx isoloop mcp`), and pages in development connect to its WebSocket on `ws://127.0.0.1:4317` (`--port`). Each connected page's exposed tools (`kernel.tools()`) become MCP tools under their topic names, with their JSON Schemas and annotations (`readOnlyHint`, `destructiveHint` for `consequential`, and a description sentence for `untrustedContent`). Tools that change something (`readOnly: false`) are offered only with `--allow-write`. `isoloop_pages` lists the connected pages, and every tool takes an optional `page`; the default is the newest page that exposes it. A page is accepted only from an `Origin` matching `--origin` (default `http://localhost:*`) and with the run's token, printed on stderr or fixed through `ISOLOOP_MCP_TOKEN`. The page side is `connectDevMCP` from `@isoloop/host/dev-mcp`.
  
  `@isoloop/protocol` gets the page wire's types, internal.

### Patch Changes

- Updated dependencies [01a658a]
- Updated dependencies [ce4dc9a]
- Updated dependencies [16b3e38]
- Updated dependencies [ffb3ef3]
- Updated dependencies [fcb9fb5]
- Updated dependencies [9137d5e]
- Updated dependencies [29f2296]
- Updated dependencies [c099c70]
- Updated dependencies [12e43d0]
- Updated dependencies [c519268]
  - @isoloop/bus@0.1.0-next.3
  - @isoloop/protocol@0.1.0-next.3
