---
"@k2b/cloud-product": minor
---

**Breaking:** The settings of a notebook show **Service accounts** instead of API keys. Each program has an account of its own there, with its own key and with View, Edit or Manage. An account can also exist without a key. `cld notebooks api-keys` and the routes behind it are gone. Use `cld service-accounts ls`, `add`, `set`, `replace-key` and `rm` with `notebooks.notebook` and the ID of the notebook. These commands are a plugin of their own: install it for each profile with `cld plugins install service-accounts`, which also updates an older version. If you choose a profile with `--profile`, add it to both commands. In most cases an older `cld` names them. The key of `add` ends after 90 days, unless you pass `--expires never` or another end. `rm --yes` deletes the whole account with its key and all its access.

Use these commands as a person who manages the notebook, signed in with the `admin` scope. A personal API key can do only a part of it, and the migration guide says which. A script finds the new key in `key.token` and no longer in `token`, and it has to read the list page by page.

The valid keys of a notebook work on after the update, each with the lower one of its two levels. All keys of a notebook shared one account before. Now each of these keys has its own, with the name of the key. If an OAuth client signs in with the old account, the client keeps this account with its ID. Without a client, the valid key that was used last usually keeps it. A script finds the account of a key by `key.id` in the list. The update leaves an old account its grant at its own notebook and its entry to Notebooks, and removes every other stored grant. A converted key never allows more than its application allowed before. One thing is new: an old key that still works can also read what is public. A key that could write only through a public share can only read afterwards. It needs a grant of its own.

Deleting a notebook ends its service accounts everywhere and removes all access stored for it. The question before it says so. If changes to the same notebook block each other, Cloud asks to try again instead of failing with an error.

A comment on a passage, its answers and its decisions keep the name of the account and "via Assistant" readable on a phone. In the card with versions and activity, a long name gets shorter and the time stays. A person's service account with rights of its own may not take back a rejection of somebody else. It now learns this before somebody is asked to approve it.
