---
"@k2b/cloud": minor
"@k2b/cloud-product": minor
---

**Breaking:** A new personal API key and a new full key of an agent have no scopes of their own any more. Only the access of their account limits them, and every personal key has an account that carries its name. The pages and `cld` look as before.

The name of a personal key stays private. The search for people and accounts no longer returns the accounts of personal keys, neither in `cld` and the access dialogs nor through `GET /api/accounts/entities`. Only an administrator who asks for the kind `user_delegated` gets them. The search in Accounts does not list them any more.

Stop all applications and update them together with Core, because an application with an older version refuses new keys. After a person has a second key, you cannot go back to an older Core.

All personal keys of one person still share what belongs to the person, also after one of them has ended: saved SQL queries and runs in Grids, their own comments and Undo in Mail, their comments on notes, tasks they claimed in Spaces, and repeated requests with the same idempotency key. Two things stay with the single key: only the key that confirmed a permanent removal in Grids can retry it, and only the key that began a file upload in Grids can finish it.

If your application uses `@k2b/cloud/services`: `ServiceAccountCredential.scopes` can now be `null`, which means that the key sets no limit. `serviceAccounts.getUserDelegated()` and `serviceAccountCredentials.getOrCreateUserDelegatedServiceAccount()` are removed without a replacement, because a person can have several accounts. `serviceAccounts.delete()` refuses the account of a personal key. Compare stored accounts with `serviceAccounts.ownIds()`, which returns all accounts of the same person. `serviceAccountCredentials.createServiceAccountWithKey()` creates an account, its key and its first access in one step. Such a key of an object enters only the application that owns the object. `serviceAccountCredentials.replaceApiKey()` replaces a key.
