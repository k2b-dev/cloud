### The column headings disappeared during scrolling and sorting

- **What happened:** Scrolling a plain table hid its headings. Requesting a different sort replaced the article table with placeholders and lost keyboard focus. In WebKit, sorting the orders could return the pane to the top even with the headings pinned.
- **Root cause:** A horizontal scroll container trapped the heading inside the scrolling pane. The recipe treated a change of order like a new result set. Moving existing rows in the DOM could also change the scroll offset before the browser painted the new order.
- **Error class:** A change in the position or order of rows discards the controls that manage them.
- **Guard:** `editable-table.browser.test.ts` checks the scroll offset as well as the heading and pointer target after a click and after Enter at the end of the list. `recipe-tables.browser.test.ts` repeats the check inside the documentation frame. `table-columns.browser.test.ts` checks the delay, focus, reduced motion and repeated requests. `table-head.render.test.tsx` checks that the current order remains distinct from the requested order.
