---
"@k2b/cloud-product": minor
---

**Breaking:** The settings of an address book in Contacts show **Service accounts** instead of API keys. Each program has an account of its own there, with one key and with View, Edit or Manage. The routes for the API keys of a book are gone. Use `cld service-accounts ls`, `add`, `set`, `replace-key` and `rm` with `contacts.book` and the ID of the book. These commands are a plugin of their own: install it for each profile with `cld plugins install service-accounts`, which also updates an older version. If you choose a profile with `--profile`, add it to both commands. The key of `add` ends after 90 days, unless you pass `--expires never` or another end. `rm --yes` deletes the account with its key and all its access.

Use these commands as a person who manages the book, signed in with the `admin` scope. A personal API key can do only a part of it, and the migration guide says which. A script finds the new key in `key.token` and no longer in `token`, and it has to read the list page by page.

The valid keys of a book work on after the update, each with the lower one of its two levels. An account with only one key keeps its ID. If several keys, or a key and an OAuth client, used the same account, only one of them keeps it; a script finds the account of a key by `key.id`. The name of an account no longer contains the title of the book. After the takeover, an account has access only at its own object, and it can still enter its own application. Every other grant is removed.

A service account now sees the books that are shared with it, whoever it belongs to, also in the directory. Only the account with which an application itself signs in gets nothing through a share with it. Through a public share, the account of an object, the account of a person with rights of its own and Code only read, also if the share allows Edit. What is shared with the account of a person with rights of its own counts only while the entry on which it rests allows this person to manage the book. Creating a book, favorites and writing notes still need a person, or an API key that acts for one.

- **Deleting a book** ends its service accounts everywhere and removes all access stored for it. The question before it says so.
- **Repeated requests:** A contact or a note that is sent twice with the same idempotency key exists once, also if a person sends it in the browser and with an API key that acts for them.
- **Requests at the same moment:** Who creates a contact, a tag or a note, or moves contacts, while the book is deleted now gets `404` or `409` in place of `500`.
