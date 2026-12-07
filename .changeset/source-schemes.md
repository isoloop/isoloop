---
'@isoloop/host': minor
'@isoloop/protocol': minor
'@isoloop/runtime': minor
---

An isolate can be loaded through a source scheme instead of a URL. `KernelConfig.sources` (`@experimental`) registers schemes by name, each with a loader module's URL and plain data: `sources: { mf: { loader, data } }`. A manifest `src` of the form `<scheme>:<rest>`, such as `mf:editor/Editor.isolate`, is then loaded in the isolate's worker by that loader module: the worker imports it once and calls its default export's `load(rest, data)`, which returns the isolate module. Members of a pool share the worker's loader module.

A scheme name is lowercase letters, digits and `-`. `http`, `https`, `blob`, `data`, `file` and `isoloop` are reserved, and `createKernel` throws `invalid_config` for them, for a missing loader URL, and for `data` that doesn't survive `structuredClone`. A `src` whose scheme isn't registered and isn't one of those URL schemes makes `spawn` throw `invalid_manifest`, naming the scheme. A loader that throws or rejects fails the isolate as a failed import does, with the same restarts.

Isolate code doesn't change, and a `src` that is a URL loads as before. A `src` with any other scheme, such as `chrome-extension:`, was resolved as a URL until now and now needs a registered scheme. `@isoloop/host` exports the `SourceScheme` type, and `@isoloop/protocol` the `InitSource` type of the `init` message's new `source` field.
