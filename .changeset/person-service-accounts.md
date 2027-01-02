---
"@k2b/cloud": minor
"@k2b/cloud-product": minor
---

**Breaking:** `cld account api-keys` is gone. `cld account service-accounts` has `list`, `remove-key` and `delete` for the service accounts that you created. `list` shows accounts with rights of their own too, and says when an administrator disabled one. `remove-key` ends the key, and the account keeps its access, but nobody can sign in with it until it gets a new key. A new account needs a sign-in that you confirm in the browser, so you create it with its key under **My account → Service accounts**; `list` prints the address. To get the new commands, update the account plugin for each profile with `cld plugins update account`; updating `cld` alone is not enough.

The routes under `/api/me/service-accounts` now cover accounts that act with all your rights as well. Creating an account and creating or replacing a key need a sign-in in the browser. A program that signed in as you with OAuth, such as `cld`, can change the name and the picture of an account, remove its key, and delete it. Replacing a key keeps everything the account has access to. Mandates go on, because they do not use the key. An email that was scheduled with the old key is not sent and goes back to the drafts when it is due. `access` in the answers can be `owner`, and `key` can be `null` in the answer to a new account.

An account stays active when its key ends. Before, revoking a personal API key also disabled its account. To stop the account itself, an administrator disables it, and the person can still delete it.

If your application uses `@k2b/cloud/services`: `serviceAccounts.ownActors()` and `serviceAccounts.ownActorsSql()` also name the deleted accounts of a person, so a request that is repeated with another key does not run twice. If your applications have separate database roles, each of them needs `SELECT` on `auth.deleted_service_accounts` for this.
