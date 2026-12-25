---
'isoloop': patch
---

`isoloop migrate --help` now says that code it finds but can't rewrite safely gets a `// isoloop-migrate:` comment. Code it doesn't find gets none.
