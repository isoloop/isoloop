---
'@isoloop/federation': patch
---

The loader's messages about shared modules name each remote and the version its build shares, read from the remote's own federation runtime. The name is the one in the remote's federation config. They no longer say which copy a remote uses, that the worker holds two, or that a module is loaded once per worker, which wasn't always true. Which copy a remote uses doesn't change. The Module Federation guide and the API reference say that a copy already loaded in a worker can decide which one a later remote uses, and the guide lists the Vite builds that run two copies (#777).
