---
'@isoloop/runtime': patch
---

After a bus restart, an isolate no longer sends the new bus a reply to a record the old bus delivered. Such a reply named its request by offset, and a memory topic numbers its records from 0 again, so it could answer another request delivered to the same isolate at that offset, with no error. The bus client now drops it, both when the old bus never answered it and when a handler makes it after the restart, and `bus.reply` resolves for it with no error. A request delivered again is answered again by its handler.
