### A folder change read the whole mailbox for one page of conversations

- **What happened:** Switching between two lists became slower as the mailbox grew, even with a fixed page of 50 conversations.
- **Root cause:** The list read recomputed the sidebar counts. The participant query also let PostgreSQL look up the sender of every message before filtering to the requested conversations. The plan for 20,000 messages performed 20,000 outbox lookups.
- **Error class:** A bounded result hides work proportional to the whole collection.
- **Guard:** `workspace-list.integration.test.ts` checks that the switch skips the sidebar read and sees the same folders under mailbox and assigned-only grants. The large-mailbox fixture pins the statement count. `performance.integration.test.ts` times the full list projection with up to 100,000 conversations.
