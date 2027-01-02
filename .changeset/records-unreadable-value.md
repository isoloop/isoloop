---
'@isoloop/bus': patch
'@isoloop/protocol': patch
---

`inspector.records()` answers when a record's value throws as it's read, such as a getter in a schema's output. Before, one such record left the whole read without an answer. Now every record comes back. When its text can't be written, `preview` is `[Unreadable]`; when its size can't be estimated, `records()` gives 0 for `bytes`. A tap, which left out a record whose text couldn't be written, now sends it.
