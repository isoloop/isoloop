---
'@isoloop/bus': patch
'@isoloop/protocol': patch
---

`inspector.records()` answers when a record's value throws as it's read, such as a getter in a schema's output. Before, one such record left the whole read without an answer. Now the other records come back as usual, and the one that can't be read has the preview `[Unreadable]`, and 0 for `bytes`. A tap, which left the record out, now sends it with the same preview.
