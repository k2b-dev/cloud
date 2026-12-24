### Retrying a page lost keyboard focus in a closed group

- **What happened:** Retry disappeared after loading more articles. Focus fell back to the page when the first new article belonged to a closed group.
- **Root cause:** Paging chose the first record in the response. The table and tile grid had no control for that record because the group was closed. An immediate request for another page could delay focus until that request finished.
- **Error class:** A focus target exists in the data but has no rendered control.
- **Guard:** `article-table.browser.test.ts` checks the first visible article in three views. `virtual-list.browser.test.ts` and `table-flow.browser.test.ts` check the group toggle when the entire new page is folded. The tests also hold the next request open and fail it after the first visible row receives focus.
