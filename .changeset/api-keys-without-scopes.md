---
"@k2b/cloud": minor
"@k2b/cloud-product": minor
---

A new personal API key and a new full key of an agent have no scopes of their own any more. Only the access of their account limits them, and every personal key has an account that carries its name. Keys from before keep working with the same rights, and the pages and `cld` look as before. In Spaces, Notebooks and Grids, a new key of an agent opens what the agent has access to, but lists, search, AI tools and imports into Grids still refuse it until these applications are changed. In Grids and Pulse it cannot create a base. Use an OAuth client or an existing key there. Update Core and the other applications together, because an application with an older version refuses new keys. After a person has a second key, you cannot go back to an older Core.

Applications can create an account, its key and its first access in one step with `serviceAccountCredentials.createServiceAccountWithKey()`, and replace a key with `serviceAccountCredentials.replaceApiKey()`. `ServiceAccountCredential.scopes` from `@k2b/cloud/services` can now be `null`, which means that the key sets no limit. `serviceAccounts.getUserDelegated()` and `serviceAccountCredentials.getOrCreateUserDelegatedServiceAccount()` are removed, because a person can have several accounts.
