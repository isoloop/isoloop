---
'@isoloop/host': minor
'@isoloop/protocol': minor
'@isoloop/devtools': minor
---

The inspection feed shows where a scheme isolate's code came from. An isolate whose `src` names a source scheme registered in `KernelConfig.sources` has `source: { scheme, detail }` (`@experimental`) in `kernel.inspect().snapshot()` and over the `inspect` grant, where `detail` is what follows `<scheme>:` in its `src`, unless the scheme sets it (`SourceScheme.detail`). An isolate loaded by URL has no `source`. The devtools panel shows it under the isolate's id in the Isolates tab. `kernel.isolates()` is unchanged.
