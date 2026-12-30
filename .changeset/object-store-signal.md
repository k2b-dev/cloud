---
"@k2b/cloud": minor
---

New for app developers: `stat({ signal })` and `delete({ signal })` of an object in `storage` end their request to S3 when the signal aborts. They fail with the same `code` with and without a signal.
