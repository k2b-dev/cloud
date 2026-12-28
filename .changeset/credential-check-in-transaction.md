---
"@k2b/cloud": minor
---

New for app developers: `isRequestCredentialCurrent(c, { db: tx })` from `@k2b/cloud/server` asks inside a transaction whether the session, key, or token of the request still works. A change that takes long can so be refused before it is stored, without a second database connection. The transaction must be READ COMMITTED.
