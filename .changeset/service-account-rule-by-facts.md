---
"@k2b/cloud": minor
"@k2b/cloud-product": minor
---

Two rules for service accounts change. Code can now read everything that is public. It never changes what is public, also when the public share allows Edit or Manage. The API key of an object, such as a Space or a contact book, now also signs in to other applications that are open to everyone who is signed in. There it can use what needs no permission of its own, such as the PDF tools. It gets nothing personal. Most applications still keep their own objects closed to such a key.

For application authors: `buildAccessPrincipalPermission()` in `@k2b/cloud/server` gives the level of a matching access entry, and the new column `permission` lets a query match public entries for Code. `canBecomeFirstManager()` answers whether a caller may create a resource at the top level. `ManagerCandidate` accepts `serviceAccountFacts` beside `serviceAccountKind`. A signed-in caller can be the key of an object of another application, so protect personal data and stored data with `auth.requireUser()` or a resource permission.
