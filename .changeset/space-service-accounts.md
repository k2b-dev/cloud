---
"@k2b/cloud-product": minor
---

**Breaking:** The settings of a Space show **Service accounts** instead of API keys. Each program has an account of its own there, with at most one key. Whoever creates an account chooses View, Edit or Manage. The Code of the Space stands in the same list. The routes for the API keys of a Space are gone. Use `cld service-accounts ls`, `add`, `set`, `replace-key` and `rm` with `spaces.space` and the ID of the Space. These commands are a plugin of their own: install it for each profile with `cld plugins install service-accounts`, which also updates an older version. If you choose a profile with `--profile`, add it to both commands. The key of `add` ends after 90 days, unless you pass `--expires never` or another end. `rm --yes` deletes the account with its key and all its access.

Use these commands as a person who manages the Space, signed in with the `admin` scope. A personal API key can do only a part of it, and the migration guide says which. A script finds the new key in `key.token` and no longer in `token`, and it has to read the list page by page.

The valid keys of a Space work on after the update, each with the lower one of its two levels. All keys of a Space shared one account before. Now each of these keys has its own, with the name of the key. Everyone with access of their own to the Space sees the name and the level of these accounts, and a manager can change the name. If an OAuth client signs in with the old account, the client keeps this account with its ID. Without a client, the valid key that was used last usually keeps it. A script finds the account of a key by `key.id` in the list. After the takeover, an account has access only at its own object, and it can still enter its own application. Every other grant is removed. A converted key never allows more than its application allowed before. One thing is new: an old key that still works can also read what is public. A key that could write only through a public share can only read afterwards. It needs a grant of its own.

A task that a key took over before the update is still held by the old account. If the service account that holds a task is disabled or deleted, the task is free now: everybody sees it so and can take it over, and its history says why.

Deleting a Space ends its service accounts everywhere and removes all access stored for it. The question before it says so. If changes to the same Space block each other, Cloud asks to try again instead of failing with an error.
