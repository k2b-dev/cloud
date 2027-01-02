---
"@k2b/cloud": minor
"@k2b/cloud-product": minor
---

**Breaking:** `codeOwnerDeleted()` and `serviceAccounts.deleteForResource()` are removed. Call `resourceEnded()` from `@k2b/cloud` instead, in the transaction that deletes the object. It ends every service account of the object at once, also its Code, and nobody can add an account to that object any more. Call `resourceRestored()` when the object comes back. Put the new `busyOnLockConflict()` around every transaction that locks the object, so that two changes that block each other answer "Try again" and not an internal error. `createAccess()` and `updateAccess()` now refuse "Manage" for the account of an object with `ACCOUNT_MANAGES_ONLY_ITS_OBJECT`, unless you name the object of the entry as `object` and the account belongs to it. If your application gives "Manage" to its own accounts, add `object`. When you update, stop all applications and start Core before the others. If your applications have separate database roles, run `GRANT SELECT, INSERT, DELETE ON auth.ended_resources TO <role>` for each of them after the new Core has started. Without it, they cannot delete an object that can have service accounts.

An application can now offer service accounts for its objects without routes of its own. It declares `serviceAccounts` at the type of the object, and Cloud adds the routes to list, create, change and delete accounts, to replace a key and to change the picture. Only a person who manages the object can use them. The section "Service accounts" on the page of the object uses these routes.

`ensureManagedServiceAccount()` creates or returns the account that an application keeps for something of its own, such as an automation, and `removeManagedServiceAccount()` removes it.

An application can add an account to an object, move one there, or enable one only in a transaction with the isolation level `READ COMMITTED`, the default of PostgreSQL. Every stricter level is refused with an error. An account that stays or becomes disabled can change in every level.

A new API key of an object now enters every application that is open to all signed-in people. There it finds only what is shared with its account, and it can read what is public. This also holds for a key that a guest created, because its account belongs to the object. Until now a key without scopes entered only the application of its object.

If a person loses the right to manage an object while they add their own service account to it, the answer is now `ACCOUNT_OWNER_DOES_NOT_MANAGE` and no longer an internal error.
