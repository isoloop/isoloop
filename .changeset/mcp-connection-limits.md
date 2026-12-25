---
'isoloop': patch
---

`isoloop mcp` now limits what one connection can queue. Pages connected with `connectDevMCP` work as before. For a page it refuses, the log shows at most 200 characters of the URL.
