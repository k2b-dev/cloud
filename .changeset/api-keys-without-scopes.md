---
"@k2b/cloud": minor
"@k2b/cloud-product": minor
---

**Breaking:** A new personal API key and a new full key of an agent have no scopes of their own any more. Only the access of their account limits them, and every personal key has an account that carries its name. The pages and `cld` look as before.

The name of a personal key stays private. The search for people and accounts no longer returns the accounts of personal keys, neither in `cld` and the access dialogs nor through `GET /api/accounts/entities`. Only an administrator who asks for the kind `user_delegated` gets them. The search in Accounts does not list them any more.

Stop all applications and update them together with Core, because an application with an older version refuses new keys. After a person has a second key, you cannot go back to an older Core.

A person in the browser and all their personal keys now share what belongs to the person, also after a key has ended: saved SQL queries and runs in Grids, their own drafts, the lock on a draft and comments in Mail, their comments on notes, tasks they claimed in Spaces, and repeated requests with the same idempotency key. So a request that began in the browser and is repeated with a key runs once. Requests from the last 24 hours before the update still count. If the browser and a key both ran the same request before the update, a repeated one is refused and returns neither result. In Mail, the events that concern a person and their own messages now include what their keys did. The history still names who acted, and an account with rights of its own shares nothing. Undo of a move in Mail works across the keys, but not yet between the browser and a key. Two things stay with the single key: only the key that confirmed a permanent removal in Grids can retry it, and only the key that began a file upload in Grids can finish it.

If your application uses `@k2b/cloud/services`: `ServiceAccountCredential.scopes` can now be `null`, which means that the key sets no limit. `serviceAccounts.getUserDelegated()` and `serviceAccountCredentials.getOrCreateUserDelegatedServiceAccount()` are removed without a replacement, because a person can have several accounts. `serviceAccounts.delete()` refuses the account of a personal key. Compare what you stored about who acted with `serviceAccounts.ownActorsSql()`, or with `serviceAccounts.ownActors()` and `serviceAccounts.isOwnActor()`: they answer with pairs of kind and id, for the person and all accounts that act with all rights of this person. `serviceAccountCredentials.createServiceAccountWithKey()` creates an account, its key and its first access in one step. Such a key of an object enters only the application that owns the object. `serviceAccountCredentials.replaceApiKey()` replaces a key.
