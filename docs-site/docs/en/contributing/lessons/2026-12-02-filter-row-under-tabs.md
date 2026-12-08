### A filter chip stood on the underline of the tabs above it

- **What happened:** Below 1080 px of its pane a list head with tabs draws its filters in a second row. The chip started on the bottom edge of the tab row and covered the mark of the open tab.
- **Root cause:** The filter row in a head block has no padding above, which suits a path or a title above it. Tabs mark the open view on the very bottom edge of their row.
- **Error class:** A spacing made for one kind of neighbour is kept for another whose edge carries a mark.
- **Guard:** `filter-head.browser.test.ts` measures the gap between the open tab and the first filter at 1024 and 768 px, and that setting a filter moves nothing in the head.
