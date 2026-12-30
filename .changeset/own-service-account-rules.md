---
"@k2b/cloud": minor
"@k2b/cloud-product": minor
---

**Breaking:** The functions that create an account or an API key for a person now work only in Core. `serviceAccountCredentials.createUserApiToken()`, `serviceAccounts.createUserDelegated()` and `serviceAccounts.createOwnOfPerson()` throw an error in every other application. So do `serviceAccountCredentials.createApiToken()` and `serviceAccountCredentials.replaceApiKey()` for an account that belongs to a person. If your application did this, send the person to the page **API keys** in their settings. For work of your application itself, keep an account at one of its objects with `ensureManagedServiceAccount()`. For accounts of objects and of the organization, these functions still work in every application.

A person can create a service account with rights of its own, together with its API key, over `POST /api/me/service-accounts`. The account starts without any access. Later it reaches only what the person shares with it and what is public. Creating it needs a browser sign-in from the last ten minutes. `GET /api/me/service-accounts` lists these accounts and says with `state` whether each key works. `DELETE /api/me/service-accounts/<account>/keys/<key>` ends a key. Over these routes, only the person sees the accounts, and no API key can use them. If an administrator disables an account, only an administrator can enable it again. There is no page for this yet.

Such an account gets only API keys without scopes, and no mandate. The functions of Cloud and the database refuse a key with scopes and a mandate, because an application with an older version of Cloud does not know that access can be at rest. An application can still store work for such an account and check it again before it runs, with `serviceAccounts.isActive()`. `readResourcePrincipals()` never names such an account, which does not mean that it may not read the object. All other accounts keep their keys and mandates.

The ID of a service account never changes.

After this update, do not take a single application back to an older version of Cloud. The only way back is the backup from before the update, together with the old versions of Core and of all applications.

If you add an API key to the account of a person or an object in your own transaction, the transaction must have the isolation level `READ COMMITTED`, the default of PostgreSQL. A stricter level gets an error, because two keys could otherwise be valid at the same time.
