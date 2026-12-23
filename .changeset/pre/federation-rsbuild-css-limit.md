---
'@isoloop/federation': patch
---

Keep CSS imports out of the code a remote built with Rsbuild exposes as an isolate. A chunk with CSS of its own crashes an isolate whose worker had a `document` when the remote's `remoteEntry.js` ran, such as an isolate with a surface in a worker of its own, with `document.getElementsByTagName is not a function`. A headless isolate in a worker of its own loads without the CSS. Import the CSS as a string with `?inline` and pass it to `ctx.styles`. The Module Federation guide says so.
