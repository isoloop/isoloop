---
'@isoloop/vite': patch
---

`isolateOrigins` also goes in the default policy's `worker-src`, next to `script-src` and `connect-src`. Firefox checks the static imports of a cross-origin isolate module against `worker-src`, so an isolate with chunks on another origin failed to start under the old policy. The hosting guide's `worker-src` row and example policy say the same.
