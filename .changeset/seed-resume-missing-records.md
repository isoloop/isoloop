---
'@isoloop/bus': patch
---

A topic's `seed` copies every old record once, also after it failed or was cut short in its first batch:

- After a failed seed, such as on a disk read error, each record published to the new topic before the next start made the seed skip one old record. If the seed had saved no progress, it never started again. It now resumes where it stopped.
- A seed cut short while its first batch was being written, as when the tab closes, never started again. It now resumes.
- In both cases where the seed never started again, `kernel.dropTopic()` on the old topic kept rejecting with `seed_pending`. It no longer does once the resumed seed ends.
- `copied` in `bus:seeded` counts only the copied records, not the ones published in between.
- With `follow`, records published to the old topic after a failed seed wait for the next start, when the seed copies them. Before, they could be copied twice.
- A topic that seeds from one whose own seed failed now waits for the rest of its records too.

A topic that an earlier version already left incomplete isn't repaired.
