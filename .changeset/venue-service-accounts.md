---
"@k2b/cloud-product": minor
---

**Breaking:** The settings of a venue show **Service accounts** instead of API keys. Each program has an account of its own there, with one key and with View, Edit or Manage. `cld venue api-keys` and the routes behind it are gone. Use `cld service-accounts ls`, `add`, `set`, `replace-key` and `rm` with `venue.venue` and the ID of the venue. An older `cld` says so. A new key ends after 90 days, unless you pass `--expires never` or another end.

Only a person who manages the venue can use these commands, signed in with the `admin` scope. A script finds the new key in `key.token` and no longer in `token`, and it has to read the list page by page.

Every key of a venue works on after the update, with the lower one of its two levels, and its account keeps its ID. The name of an account no longer contains the title of the venue.

A service account of any kind now sees the venues that are shared with it. The account of a person with rights of its own counts only while this person manages the venue, and the list says **Paused** otherwise. Taking a shift and creating a venue still need a person. Deleting a venue ends its service accounts everywhere and removes all access stored for it. The question before it says so.
