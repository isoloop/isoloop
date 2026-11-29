---
'@isoloop/react': patch
'@isoloop/preact': patch
---

`useWatch` takes the next view after the frame that shows the current one, so a fast burst reaches a component at about one view per frame instead of about one per record. Other isolates sharing the worker keep their share of the thread. While the page is hidden, a watched component waits for its next frame and then shows the newest values.
