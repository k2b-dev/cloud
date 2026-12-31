---
"@k2b/cloud-product": minor
---

**Breaking:** The settings of a notebook show **Service accounts** instead of API keys. Each program has an account of its own there, with one key and with View, Edit or Manage. `cld notebooks api-keys` and the routes behind it are gone. Use `cld service-accounts ls`, `add`, `set`, `replace-key` and `rm` with `notebooks.notebook` and the ID of the notebook. These commands are a plugin of their own: install it for each profile with `cld plugins install service-accounts`, which also updates an older version. If you choose a profile with `--profile`, add it to both commands. In most cases an older `cld` names them. The key of `add` ends after 90 days, unless you pass `--expires never` or another end. `rm --yes` deletes the whole account with its key and all its access.

Use these commands as a person who manages the notebook, signed in with the `admin` scope. A personal API key can do only a part of it, and the migration guide says which. A script finds the new key in `key.token` and no longer in `token`, and it has to read the list page by page.

The valid keys of a notebook work on after the update, each with the lower one of its two levels. All keys of a notebook shared one account before. Now each has its own, with the name of the key. Only one of them keeps the ID of the old account: the key that was used last, or an OAuth client if one signs in with it. A script finds the account of a key by `key.id` in the list. After the update, an account from before has access only at its own notebook, and it can still enter Notebooks. Every other access of it is removed.

Deleting a notebook ends its service accounts everywhere and removes all access stored for it. The question before it says so. If two people change the same notebook at once and one of them has to wait too long, Cloud asks to try again instead of failing with an error.

A comment on a passage, its answers and its decisions keep the name of the account and "via Assistant" readable on a phone. In the card with versions and activity, a long name gets shorter and the time stays. Before somebody approves that a program takes back a rejection of somebody else, the program learns that it may not do this.
