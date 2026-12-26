# M11: Pure kernel core (outline)

**Goal:** the kernel's decisions written as pure steps, `step(state, input) → [state, effects]`, with a thin shell that owns workers, ports, timers and the DOM and carries the effects out.

**Done when:** `createKernel`'s decisions live in pure modules inside `@isoloop/host`, each tested with synthetic clocks and no workers; `kernel.ts` and the bus controller (`bus/controller.ts`) are split along them, and the controller's long test file (`controller-respond.test.ts`) with it; each is within the file-length limit of [ADR 0032](../adr/0032-size-and-complexity-limits.md), and anything still over another limit stays listed with its reason; and the API check reports no change, so it ships as a refactor with no changeset.

**Depends on:** 0.1.1 being out, so the split doesn't collide with the host fixes. Runs after `0.2.0` ships, alongside `0.3.0`, and is done before [M12 Tauri](m12-tauri.md) starts (the [releases table](roadmap.md#releases)). Runs after [M14 Big-file split](m14-big-file-split.md), which splits the large files outside `@isoloop/host`, sets the limits and leaves the host's three long files to this milestone.

Added 2026-11-24 from a design exploration on 2026-11-20. Grilled before it gets a task list.

## What

The supervisor already works this way: `supervisor/machine.ts` only decides, and the kernel feeds it inputs and runs its effects, so its transition table is tested with plain numbers. The same split would cover the rest of `createKernel` (about 1,240 lines in one closure): spawn, stop and restart bookkeeping, pools and suspension, the router's decisions, the bus controller's state, and the balancer's choices.

## Why

- **Tests:** each part tested like the supervisor, with synthetic clocks and no workers.
- **The seam for splitting `kernel.ts` and the bus controller.** The limits of ADR 0032 say both are due for a split; the pure steps say where to cut.
- **Other shells:** [M12 Tauri](m12-tauri.md) and Node or Bun ([Towards 2.0](roadmap.md#towards-20-node-bun-and-server-side-rendering)) reuse the core with their own shell. A Rust port of the core becomes possible later, and isn't a goal.

**Not WASM:** nearly all of the kernel's work is Web API calls (workers, `MessageChannel`, timers, the DOM), which WASM can't make directly, so moving the kernel to WASM gains nothing. The bus broker already has no DOM and runs its tests in Node ([design §6](../design/system-design.md#6-isoloopbus)), so the bus side is mostly there.

## In steps

1. The API check, before any split of `kernel.ts` ([below](#the-api-check-first)).
2. Pure modules inside `@isoloop/host`, next to `machine.ts`, with the API check reporting no change.
3. A separate `@isoloop/core` package only when a second shell needs it, with an ADR, since it's a new published package.

## The API check first

`scripts/ci/api-check.ts` has two problems that a split of `kernel.ts` runs into:

- **A false alarm.** Moving types out of `kernel.ts` makes the check report a change, although the exported names and the `createKernel` declaration are the same.
- **A missed change.** The check doesn't report a change to `createKernel`'s signature, because it reads a member's `@internal` comment too far.

A fix must still catch a type re-pointed to a different type of the same name: in the same file, where a `Report` of the package's own becomes the DOM library's, and across files. Comparing declarations by bare name isn't enough, since both types have the same name.

## Open questions

- How effects are ordered against microtasks and port messages.
- Whether the balancer's decisions move with the kernel's or stay in `@isoloop/balancer`.
