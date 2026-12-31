---
"@k2b/cloud-product": minor
---

**Breaking:** The settings of a venue show **Service accounts** instead of API keys. Each program has an account of its own there, with one key and with View, Edit or Manage. `cld venue api-keys` and the routes behind it are gone. Use `cld service-accounts ls`, `add`, `set`, `replace-key` and `rm` with `venue.venue` and the ID of the venue. These commands are a plugin of their own: install it for each profile with `cld plugins install service-accounts`, which also updates an older version. If you choose a profile with `--profile`, add it to both commands. An older `cld` says so. The key of `add` ends after 90 days, unless you pass `--expires never` or another end. `replace-key` keeps the end of the old key, also if it never ends.

Use these commands as a person who manages the venue, signed in with the `admin` scope. A personal API key can do only a part of it, and the migration guide says which. A script finds the new key in `key.token` and no longer in `token`, and it has to read the list page by page.

The valid keys of a venue work on after the update, each with the lower one of its two levels. The account of a key keeps its ID. Only if an OAuth client signs in with the same account, the client keeps it and the key gets an account of its own. A script finds the account of a key by `key.id` in the list. The name of an account no longer contains the title of the venue.

A service account now sees the venues that are shared with it, whoever it belongs to. Only the account with which an application itself signs in gets nothing through a share with it and uses only what is public. Through a public share, the account of an object, the account of a person with rights of its own and Code only read, also if the share allows Edit. The account of a person with rights of its own counts only while this person manages the venue. Taking a shift and creating a venue still need a person, or an API key that acts for one. Deleting a venue ends its service accounts everywhere and removes all access stored for it. The question before it says so.
