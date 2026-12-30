---
"@k2b/cloud": minor
"@k2b/cloud-product": minor
---

**Breaking:** `cld account api-keys` is gone. `cld account service-accounts` has `list`, `remove-key` and `delete` for the service accounts that you created. `list` shows accounts with rights of their own too, and says when an administrator disabled one. `remove-key` ends the key, and the account keeps its access. A new account and a new key need a sign-in that you confirm in the browser, so you create them under **My account → API keys**; `list` prints the address.

The routes under `/api/me/service-accounts` now cover accounts that act with all your rights as well. A program can create an account with or without a key, set its name and picture, create, replace and remove its key, and delete it. Replacing a key keeps everything the account has access to. `access` in the answers can be `owner`, and `key` can be `null` in the answer to a new account.

An account stays active when its key ends. Before, revoking a personal API key also disabled its account. To stop the account itself, an administrator disables it, and the person can still delete it.

If your application uses `@k2b/cloud/services`: `serviceAccounts.ownActors()` and `serviceAccounts.ownActorsSql()` also name the deleted accounts of a person, so a request that is repeated with another key does not run twice.
