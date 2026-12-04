### A retry test sampled phone rows before the first resize delivery

- **What happened:** The log-list retry browser test intermittently found zero loading rows instead of 15 and blocked the merge queue.
- **Root cause:** Retry remounts the table. Its phone rows appear in the first `ResizeObserver` delivery, but the test counted them immediately after the request started. The retry response also used a fixed delay, allowing it to replace the loading state before assertions finished.
- **Error class:** Browser assertions sample a transient state without controlling its entry and exit.
- **Guard:** `LogsScreen.browser.test.ts` waits for the remounted table to settle and holds the retry response until all loading-state assertions finish, then releases it and checks the search result on desktop and phone. Held responses are also released in cleanup.
