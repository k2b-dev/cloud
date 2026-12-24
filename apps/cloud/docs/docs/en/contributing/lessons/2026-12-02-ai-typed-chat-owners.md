### A conversation owner is a typed principal

- **What happened:** Assistant conversations stored only a person FK, so an independently authenticated agent could not own a chat.
- **Root cause:** Chat ownership and creation deduplication assumed every principal was an `auth.users` row. Reusing an account UUID in that column would either fail its FK or confuse a person with an account of the same UUID.
- **Error class:** A storage boundary collapses distinct principal types into one person's identifier.
- **Guard:** `conversation-owners.integration.test.ts` checks typed creation, concurrent deduplication, equal UUIDs, owner-scoped reads and mutations, place uniqueness, deletion and repeated migration. Each CHECK/FK rejection starts its SQL query with `.execute()`; removing its constraint must fail that individual case. The `lazy-sql-assertions` rule prevents passing unstarted queries to promise matchers. Existing store integration tests keep the legacy person input working.
