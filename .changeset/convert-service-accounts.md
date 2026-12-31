---
"@k2b/cloud": minor
"@k2b/cloud-product": minor
---

**Breaking:** At its first start, the new Core converts the service accounts and API keys that are there, once. Stop all applications, back up the database, start Core alone, wait until it is ready, and then start the others. With a large audit log this first start can take several minutes and must not be interrupted: the update notes say how to estimate the time and the disk space. If your applications have separate database roles, give them the grants from the update notes before you start them. The way back is the backup.

- **These keys end:** keys of people with any scope, keys of agents without `admin`, all keys that only open AI models, and metrics tokens without the scope `metrics:read`. Run `count-service-accounts.ts` before the update: it lists the valid ones with their owners. Keys of objects that are gone or in the trash end too, but later: at the earliest 10 minutes after the application of the object is ready, if it still does not find the object then. The command does not list them, but the update notes have a query for them and say how to keep them.
- **These keys go on with the same rights:** personal keys with full access, keys of agents with `admin`, and keys of applications. Every personal key gets an account of its own that carries its name.
- **These keys and OAuth clients pause:** keys of a Space, a notebook or another object are refused until the application of the object has taken their accounts over. The source keys of Pulse are such keys too. A key that you create after the update works right away: create a new API key at the source in Pulse, and enter it in the program that sends the data. Metrics tokens with the scope `metrics:read` go on as soon as Gateway operations has started. An OAuth client that signs in as the account of an object pauses too: after the update, link it to the account of a new key at the same object with `cld oauth clients update <client> --service-account-id <id>`. Accounts shows the old accounts as "Waiting for its app". Nobody can end the wait by hand.
- Accounts of people and objects that no valid key and no OAuth client uses are disabled, not deleted. Only an account whose object is gone or in the trash is deleted later, at the earliest 10 minutes after the application of the object is ready. The command lists them afterwards, and `cld admin service-accounts enable <id> --yes` enables one again.
- Names of accounts no longer show the title of an object, also in the audit log and in the log of outgoing mail. They carry the name of their key, or "API key".

A key of an agent with `admin` but without `read` may now search the shared directory. It finds only what an administrator shared with exactly this account. Such a key can also do more in an application from elsewhere that asks for `read` by its name.

A key without scopes now works everywhere in Spaces, Notebooks, Grids and Pulse, also in lists, search, live updates and AI tools.

If your application uses `@k2b/cloud`: an empty list of scopes allows nothing now, also for the key of a person. Ask `hasCredentialScope()` or `actorCredentialScopeCeiling()` from `@k2b/cloud/server` instead of comparing the name of a scope. `credentialScopeCeiling()` has no `accountKind` any more, `serviceAccountCredentials.createApiToken()` needs `scopes`, `serviceAccounts.setStatus()` returns the new status, and a service account can have the status `waiting`. `serviceAccounts.getByResource()` returns only the managed account of an application, and no account of an object that waits.
