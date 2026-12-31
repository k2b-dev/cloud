---
"@k2b/cloud": minor
"@k2b/cloud-product": minor
---

**Breaking:** Accounts and `cld` have one kind of account for programs now, the service account. What was called an agent is a service account of the organization. Existing accounts, keys, groups and shares stay as they are.

- `cld admin service-accounts` does everything: list, show, create, enable, disable, rotate the secret, keys and picture. `cld admin agents` is gone. Use `create`, `list` instead of `ls`, `disable` instead of `revoke`, `rotate-secret`, `keys` and `avatar` of the new command. To get it, update the admin plugin for each profile with `cld plugins update admin`.
- `cld accounts service-accounts list` and `revoke` are gone. Use `cld admin service-accounts keys list` without an account for the keys of all accounts, and `cld admin service-accounts keys revoke <account> <key>`.
- A new key of the organization has no scopes and no choice "AI models only". The access of its account is its only limit. It does not open the OpenAI-compatible API. That API accepts only keys for AI models, and nobody can create one any more, so no new key opens it at the moment.
- The lists of keys for administrators name the account and its owner: a person, an object or the organization. An administrator can disable and enable the accounts of the organization, of people and of objects. The account with which an app signs in is still stopped under **Administration → Apps**, and an account of Code under **Administration → Code**. The list of keys and the record of a person also show accounts of people with rights of their own; no search and no picker finds these. If you enable an account that waits for its app, it goes on waiting.
- Lists of keys say when a key does not work because of its account or of the person who owns the account, for example "Account disabled". People see it for their own keys under **My account → Service accounts** and in the lists of keys in Spaces, Notebooks, Contacts, Venue, Pulse, Observability and `cld`. The API answers it as `state`. An administrator also sees the account of each key under **Administration → People**.
- Only accounts of the organization can be members or managers of a group.
- The administrator routes for service accounts refuse `kind`, `access` and `scopes`, and answer with `owner`. `GET /api/accounts/accounts` calls the kinds `person`, `organization` and `object`. Old addresses in Accounts still lead to the same account or list.

The `owner` of an API key has a new form, in `listOverview()` and `getOverview()` of `serviceAccountCredentials`, in the administrator routes and in `cld … --json`. Read the ID and the name of the account from `serviceAccount`.

- A person: `{ kind: "person", userId, uid, name, mail }` instead of `{ type: "user", userId, uid, displayName, mail, avatarHash }`.
- An object: `{ kind: "resource", ref: { type, id } }` instead of `{ type: "resource", appId, resourceType, resourceId }`.
- The organization: `{ kind: "organization" }` instead of `{ type: "standalone", serviceAccountId, name, kind }`.

If your application uses `@k2b/cloud`: The type `ServiceAccountCredentialOwner` is gone, use `AdminServiceAccountOwner` from `@k2b/cloud/contracts`. `GroupMember` and the entry for `principalLabel()` have no `serviceAccountKind` any more, leave it out. `openProfilePictureDialog()` takes the subject `"service_account"` instead of `"agent"`. The types and routes for lists of accounts, people, groups and directory shares also say `service_account`, `organization` or `object` now; the documentation page "Deprecations and migrations" names every field. API keys have the new field `state`; `ResourceApiKeys` shows it, and `@k2b/cloud/shared/api-key-state` has the words for your own lists.
