---
'@isoloop/bus': patch
---

A topic's `seed` resumes after it failed or was cut short in its first batch, and records published in between no longer cost old records:

- After a failed seed, such as on a disk read error, each record published to the new topic before the next start made the seed skip one old record. It now resumes at the record where it failed.
- A seed that failed or was cut short before it saved any progress never started again once the new topic held a record. It now resumes.
- In both cases where the seed never started again, `kernel.dropTopic()` on the old topic kept rejecting with `seed_pending`. It no longer does once the resumed seed ends.
- `copied` in `bus:seeded` counts only the copied records, not the ones published in between.
- A topic that seeds from one whose own seed failed now waits for the rest of its records too.

After a failed seed, the records copied at the next start come after what was published to the new topic in between, so on a compacted topic an old value can replace a newer one with the same key. With `follow`, old-topic records published between the failure and the next start can be copied twice. A topic that an earlier version already left incomplete isn't repaired.
