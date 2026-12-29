---
"@k2b/cloud": minor
---

New for app developers: `storage.file(key).download({ range, signal })` reads a file for a person who may have a slow line or pause. It has no limit for the whole time, asks again when S3 is busy, and keeps no request to S3 open while the person pauses.
