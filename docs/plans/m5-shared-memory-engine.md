# M5: Shared-memory log engine (outline)

**Goal:** an opt-in Rust/WASM `LogEngine` that keeps the log in a `SharedArrayBuffer` ring buffer, so isolates read records from shared memory with no copy per subscriber, benchmarked against the TS engine.

**Done when** (RFC 0001): benchmark results are published, whichever engine wins.

Depends only on the `LogEngine` interface and the throughput bench, and reuses M2b's codec. Planned for `0.4.0`, after [M5b Delivery batching](m5b-delivery-batching.md) and [M10 Bus pacing](m10-bus-pacing.md) in `0.3.0` (the [releases table](roadmap.md#releases), decided 2026-11-24); it gets a full task list when it's next to start.

## Main work items

1. **Design note / ADR:** ring-buffer layout (header, per-topic segments, record framing), the encoding of values (structured clone can't write to SAB, so values need a binary codec, e.g. MessagePack or CBOR), and the reader protocol: isolates read directly through `Atomics.wait`/`notify`, or via a lightweight read API in the isolate runtime.
2. **`packages/bus-wasm`:** a Rust crate with `wasm-bindgen`, implementing the engine; a TS wrapper that implements `LogEngine`.
3. **Conformance:** passes the M2 engine conformance suite unchanged.
4. **Zero-copy reads in isolates:** the isolate runtime gets SAB handles at `init` when the host is cross-origin isolated (COOP/COEP), and falls back to `deliver` otherwise.
5. **Benchmarks:** the M2 throughput bench plus memory per subscriber and fan-out at 10/50/100 subscribers, run against both engines on Chromium, Firefox and WebKit.
6. **Publish results** in the docs and a post, including the case where the TS engine wins.
7. **Evaluate a `SharedArrayBuffer` render channel** against `postMessage` patches (it could win back about one frame per click on Chromium; needs cross-origin isolation, as the engine does). See the [click-to-paint investigation](../investigations/click-to-paint-latency.md). An ADR only if the numbers justify it.

Two milestones build on this one: [M8 Watchers](m8-watchers.md) W3 (shared watch slots), in the same minor, uses its cross-origin isolated setup, and [M12 Tauri](m12-tauri.md), in `0.5.0`, reuses its Rust code for the segment format. Neither waits on the engine's verdict: W3 ships whichever engine wins, and by `0.5.0` the verdict is known, so M12 reuses this engine's segment code or writes its own.

Two later milestones reuse it too. [M15 Derived topics](m15-derived-topics.md)'s Rust engine uses this milestone's toolchain, binary codec and `SharedArrayBuffer` setup. [M16 Native runtimes](m16-native-runtimes.md) runs this engine in the Tauri core, so it must build natively, not only as WASM: keep the engine's core in a crate with no `wasm-bindgen` dependency, and the bindings in a crate of their own.

Delivery batching across tasks (the TS engine's M2 shortfall against the 50k records/s budget) is a separate spike that runs before this milestone: [M5b Delivery batching](m5b-delivery-batching.md).

## Open risks

- The binary value codec may cost more than the copies it saves; measure early with a TS-only SAB prototype before writing Rust.
- COOP/COEP breaks many third-party embeds, which limits who can use this; keep it opt-in.
