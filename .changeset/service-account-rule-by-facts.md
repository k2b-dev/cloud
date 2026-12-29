---
"@k2b/cloud": minor
"@k2b/cloud-product": minor
---

**Breaking:** API keys that exist already reach more from now on. This also holds for the key of one object, such as a Space or a contact book, once it works. Keys of objects from before the update are refused at first, and a new one works right away. Such a key signs in to every application that is open to all signed-in people. There it can use what needs no permission of its own, such as the PDF tools, and what is shared with its account. It can also read what is public. It gets nothing personal. Most applications still keep their own objects closed to such a key. If a key must not do this, revoke it.

Code can now read everything that is public. Code and the API keys of objects never change what is public, also when the public share allows Edit or Manage. The key of an object can write only with a permission of its own. Before you update, find the public shares that allow more than View with the query in the update notes.

For application authors: a signed-in caller can now be the key of an object of another application. A route with personal data, or one that stores something for its caller, must check `auth.requireUser()` or a permission on the object. `buildAccessPrincipalPermission()` in `@k2b/cloud/server` gives the level of a matching access entry, and the new column `permission` lets a query match public entries for Code and for the accounts of objects. Without this column, such an account no longer matches a public entry, so add it to every query where a key of an object must read what is public. `canBecomeFirstManager()` answers whether a caller may create a resource at the top level. `ManagerCandidate` accepts `serviceAccountFacts` beside `serviceAccountKind`.
