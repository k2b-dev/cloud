### Keep the selection actions reachable during a search

- **What happened:** On a phone the search field covered the download button after an administrator selected kept conversations.
- **Root cause:** A search with text stays open over the header. The selection bar also needed that space.
- **Error class:** Two controls compete for the same touch target.
- **Guard:** Mail hides the search while the selection is active. The browser test in `mail-admin.browser.test.ts` selects across two batches in a filtered list, clicks the download button and checks that clearing the selection restores the search text.
