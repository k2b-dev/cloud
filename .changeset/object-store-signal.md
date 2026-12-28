---
"@k2b/cloud": minor
---

New for app developers: `stat({ signal })` and `delete({ signal })` of an object in `storage` end their request to S3 when the signal aborts. Without a signal they work as before.
