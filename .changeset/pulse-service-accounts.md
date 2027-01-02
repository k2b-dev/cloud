---
"@k2b/cloud-product": minor
---

**Breaking:** The details of an HTTP source in Pulse show **Service accounts** instead of API keys. Each program has an account of its own there, with at most one key. It can send to this source, needs no other access, and reads nothing in the base. Only people who manage the base can create one, and only while the base is active. The routes for the API keys of a source and the commands `cld pulse source-tokens` are gone. Use `cld service-accounts ls`, `add`, `set`, `replace-key` and `rm` with `pulse.source` and the ID of the source. These commands are a plugin of their own: install it for each profile with `cld plugins install service-accounts`, which also updates an older version. If you choose a profile with `--profile`, add it to both commands. The key of `add` ends after 90 days, unless you pass `--expires never` or another end. `rm --yes` deletes the account with its key and all its access.

Use these commands as a person who manages the base, signed in with the `admin` scope. A personal API key can do only a part of it, and the migration guide says which. A script finds the new key in `key.token` and no longer in `token`, and it has to read the list page by page.

The valid keys that can send work on after the update, as soon as Pulse has started. Before that they get `401`. Send such a batch again with the same `Idempotency-Key`. A key that could not send ends. If an OAuth client uses the old account, the client keeps it with its ID, and every valid key gets a new account. Without a client, one valid key keeps it, usually the one that was used last, and the others get new accounts. To find the account of a key, run `cld service-accounts ls pulse.source <source-id> --json`, search `items` for the entry with the ID of the key in `key.id`, and read the ID of the account from its `id`. After the takeover, an account has access only at its own object, and it can still enter its own application. Every other grant is removed.

- **Service accounts of a base:** A program that reads a base or works in it gets an account of the base with View, Edit or Manage, in the settings under **Members** or with `cld service-accounts add pulse.base <base-id>`. Everyone with access of their own sees its name and level, and only people with Manage see its key.
- **Deleting a source** ends its service accounts. Deleting a base ends its own and those of all its sources at once. The question before it says so.
- **Details of a source:** They now also open for people with Edit who do not manage the base.
