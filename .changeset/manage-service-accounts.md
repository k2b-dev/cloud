---
"@k2b/cloud": minor
"@k2b/cloud-product": minor
---

**Breaking:** Accounts and `cld` have one kind of account for programs now, the service account. What was called an agent is a service account of the organization. Existing accounts, keys, groups and shares stay as they are.

- `cld admin service-accounts` does everything: list, show, create, enable, disable, rotate the secret, keys and picture. `cld admin agents` is gone. Use `create`, `list` instead of `ls`, `disable` instead of `revoke`, `rotate-secret`, `keys` and `avatar` of the new command.
- `cld accounts service-accounts list` and `revoke` are gone. Use `cld admin service-accounts keys list` without an account for the keys of all accounts, and `cld admin service-accounts keys revoke <account> <key>`.
- A new key of the organization has no scopes and no choice "AI models only". The access of its account is its only limit. Until the OpenAI-compatible API accepts such keys, only personal keys open it.
- Every list of keys names the account and its owner: a person, an object or the organization. An administrator can disable and enable the accounts of the organization, of people and of objects. The list of keys and the record of a person also show accounts of people with rights of their own; no search and no picker finds these. An account that waits for its app goes on waiting.
- Every list of keys says when a key does not work because of its account or of the person who owns the account, for example "Account disabled". People see it for their own keys under **My account → API keys**, where the overview now counts only keys that work, and in the lists of keys in Spaces, Notebooks, Contacts, Venue, Pulse, Observability and `cld`. The API answers it as `state`. An administrator also sees the account of each key under **Administration → People**.
- Only accounts of the organization can be members or managers of a group.
- The administrator routes for service accounts refuse `kind`, `access` and `scopes`, and answer with `owner`. `GET /api/accounts/accounts` calls the kinds `person`, `organization` and `object`. Old addresses in Accounts still lead to the same account or list.

If your application uses `@k2b/cloud`: `openProfilePictureDialog()` takes the subject `"service_account"` instead of `"agent"`. API keys have the new field `state`; `ResourceApiKeys` shows it, and `@k2b/cloud/shared/api-key-state` has the words for your own lists.
