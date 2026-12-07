---
'@isoloop/host': minor
'@isoloop/protocol': minor
'@isoloop/runtime': minor
---

An isolate can be loaded through a source scheme instead of a URL. `KernelConfig.sources` (`@experimental`) registers schemes by name, each with a loader module's URL and plain data: `sources: { mf: { loader, data } }`. A manifest `src` of the form `<scheme>:<rest>`, such as `mf:editor/Editor.isolate`, is then loaded in the isolate's worker by that loader module: the worker imports it once and calls its default export's `load(rest, data)`, which returns the isolate module. Members of a pool share the worker's loader module.

A scheme name starts with a lowercase letter, then lowercase letters, digits and `-`. `http`, `https`, `blob`, `data`, `file` and `isoloop` are reserved, and `createKernel` throws `invalid_config` for them, for a missing loader URL, and for `data` that doesn't survive `structuredClone`. A loader that throws or rejects fails the isolate as a failed import does, with the same restarts.

A `src` such as `mff:editor/Editor.isolate`, a scheme followed by no `//` that isn't registered and isn't one of those URL schemes, makes `spawn` throw `invalid_manifest`, naming the scheme. Before, such a `src` was resolved as a URL and its import failed in the worker. A `src` with `//` after its scheme, such as `chrome-extension://…`, loads as a URL, as before.

Isolate code doesn't change. `@isoloop/host` exports the `SourceScheme` type, and `@isoloop/protocol` the `InitSource` type of the `init` message's new `source` field.
