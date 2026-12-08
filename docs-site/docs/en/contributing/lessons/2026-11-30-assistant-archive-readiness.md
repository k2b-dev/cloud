### Wait for a history query, not one page of DOM rows

- **What happened:** The search-reset guard in #4921 made merge groups fail in both wide Assistant history cases: it expected 20 rows but WebKit rendered 21 or 25.
- **Root cause:** The guard equated the API page size with the rendered row count. The virtual feed can load another page automatically and render a viewport-dependent window. A cleared query can therefore be ready with more than 20 rows. The historical menu-selection failure from #4911 remains unconfirmed on the replacement interface.
- **Error class:** A virtualized list’s DOM size mistaken for query completion.
- **Guard:** `waitForHistoryResults()` waits for the query-specific result total and the feed’s `aria-busy=false` state. The browser test uses it for the search and its reset, then observes the selected archive tab and restore action. The existing thousand-chat case separately guards bounded rendering. No production behavior, deadlines, sleeps, or retries change.
