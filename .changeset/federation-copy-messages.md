---
'@isoloop/federation': patch
---

The loader's messages about shared modules claim only what the loader can know. When a remote brings another version of a module the loader provides, the message says that the remote uses the loader's copy, that it didn't take it, or that the loader can't tell, when an earlier or simultaneous load may have taken it. It no longer says that the worker holds two copies, which wasn't always true. The message for a module the loader doesn't provide now ends at "add it to defineMfLoader's shared", without "to load it once per worker". Which copy a remote uses doesn't change. The Module Federation guide and the API reference say that a copy already loaded in a worker can decide which one a later remote uses, and the guide lists the Vite builds that run two copies (#777).
