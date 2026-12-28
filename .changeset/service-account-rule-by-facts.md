---
"@k2b/cloud": minor
"@k2b/cloud-product": minor
---

**Breaking:** API keys that exist already reach more from now on. This also holds for a key that somebody created for one object only, such as a Space or a contact book: it now signs in to every application that is open to all signed-in people. There it can use what needs no permission of its own, such as the PDF tools, and what is public or shared with its account. It gets nothing personal. Most applications still keep their own objects closed to such a key. If a key must not do this, revoke it.

Code can now read everything that is public. It never changes what is public, also when the public share allows Edit or Manage.

For application authors: a signed-in caller can now be the key of an object of another application. A route with personal data, or one that stores something for its caller, must check `auth.requireUser()` or a permission on the object. `buildAccessPrincipalPermission()` in `@k2b/cloud/server` gives the level of a matching access entry, and the new column `permission` lets a query match public entries for Code. `canBecomeFirstManager()` answers whether a caller may create a resource at the top level. `ManagerCandidate` accepts `serviceAccountFacts` beside `serviceAccountKind`.
