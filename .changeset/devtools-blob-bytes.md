---
'@isoloop/bus': minor
'@isoloop/protocol': minor
'@isoloop/host': minor
'@isoloop/runtime': minor
'@isoloop/devtools': minor
'isoloop': minor
---

The inspection feed and the devtools show the size of the `Blob`s and `File`s in a record. The bus counts each as a handle, about 8 bytes, so a record with a 60 MB file showed as a few bytes. An `InspectRecord` now has `blobBytes` (`@experimental`), the total size of the `Blob`s and `File`s in the value, absent when it's 0. The devtools Messages tab and its Record panel show it after the estimate (`28 B + 60.0 MB blob`), and a value's preview shows `File(62914560)` or `Blob(62914560)` instead of `{}`. The dev MCP's `isoloop_records` and `isoloop_tap` return `blobBytes` too. `bytes`, `maxRecordBytes`, `too_large` and the byte rates count as before.
