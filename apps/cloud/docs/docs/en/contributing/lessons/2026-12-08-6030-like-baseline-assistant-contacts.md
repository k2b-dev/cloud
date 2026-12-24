### Assistant and Contacts searches read %, _ and \ as wildcards

- **What happened:** A search for `_` in the Assistant's chat list or in Contacts matched every chat or contact with at least one character. `%` and `\` also acted as wildcards (#6030). These searches only return rows the reader may see, so they showed no foreign data, only too many matches.
- **Root cause:** Eight patterns built as `` `%${query}%` `` from the raw text were not part of the fix in #6008. They stayed in the `like-patterns` baseline as known follow-ups: the chat list search, its title ranking and the message search in `packages/cloud/src/ai/store.ts`, and the address book administration and contact searches in Contacts.
- **Error class:** A search pattern built from user text without escaping, so the text's own `%`, `_` and `\` act as wildcards. The baseline kept it alive outside the first fix.
- **Guard:** The eight lines are gone from `scripts/checks/like-patterns.baseline`, so the `like-patterns` rule now fails on any unescaped pattern in these files. `search-wildcards.integration.test.ts` in `packages/cloud/src/ai` and in `packages/contacts/src/service` search for `%`, `_` and `\` against Postgres.
