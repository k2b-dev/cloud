### Bind a reply to the chosen message before opening the editor

- **What happened:** An older message could open a reply to a different sender. Stale suggestions and expired delivery actions also remained available.
- **Root cause:** The first reply used the latest message. Pointer selection skipped the query check, and some actions relied on a previously valid time.
- **Error class:** Committing an action against stale context.
- **Guard:** `mail-v2.browser.test.ts` checks the first reply request and confirms an expired delivery time. Recipient and draft panel tests cover stale results, failed lookup and the end of the undo period.
