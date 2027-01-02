---
'@isoloop/runtime': patch
---

An isolate the host refuses with `runtime_too_old` no longer has its `start` called, in its own worker or in a pool. Before, `start` ran until the host stopped the isolate, and what it published could reach the bus. The same goes for one refused with `render_format_mismatch`. `start` was already skipped for `isolate_too_old`.
