---
"@k2b/cloud": minor
"@k2b/cloud-product": minor
---

A person who manages a shared agent finds its account by name in the access dialog of every application and can give it every level except "Manage". Nobody else finds it. Search results and access entries show this account with `organization` in `serviceAccountOwner`, `own` in `serviceAccountAccess`, and the word "Agent", so an application with an older copy of the dialog needs no change. Entries of an account that an application manages have the new field `serviceAccountManagedByApp`, and the dialogs no longer offer "Manage" for it. If an agent can never have what your picker gives, pass `allowSharedAgents={false}` to `PrincipalPicker` from `@k2b/cloud/access/v2`; an agent cannot be in a directory share, for example. A picker with `serviceAccountOwner="organization"` finds agents only with `allowSharedAgents`.

Chat, Spaces, Grids, and the server storage and templates of Files take the account as they take one of the organization. In the administration of Files, the saved access to a storage names and describes an account of Code in your language, as the picker does. New for applications: the type `core.agent` with the reader `core.agent.read`, `openAgentAccess()` from `@k2b/cloud/access/agent` with the routes `/api/ai/agents/{id}/access`, `managedAccountDisplay()` from `@k2b/cloud/server`, and `isSharedAgentAccount()` from `@k2b/cloud/services`. `principalFace()` from `@k2b/cloud/access/v2` gives the picture or the sign that the access dialogs show for a person, a group, or an account, so a list of your own can show the same one.

Nobody can create a shared agent in Cloud yet.
