---
'@isoloop/host': minor
'@isoloop/protocol': minor
---

A source scheme can say what the inspection feed shows as its isolates' source: `SourceScheme.detail(rest)` (`@experimental`) runs on the page and returns the feed's `source.detail`, such as a remote's entry URL. Without it, or when it throws, `detail` is the part of `src` after `<scheme>:`. `KernelConfig.sources` refuses a `detail` that isn't a function with `invalid_config`.
