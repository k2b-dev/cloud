### Older activity could close an open group in Files

- **What happened:** An expanded group collapsed when the next page added older files to it.
- **Root cause:** The group key came from the oldest loaded row. Loading a continuation changed that row and replaced the disclosure.
- **Error class:** A paginated group takes its identity from the edge that grows.
- **Guard:** `history-compact.test.ts` checks the same group key before and after paging. `History.browser.test.ts` opens six entries during a delayed read, retries the failed page and checks all twelve entries after scrolling away and back.
