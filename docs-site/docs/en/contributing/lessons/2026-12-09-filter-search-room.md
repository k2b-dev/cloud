### Filter buttons must leave the search room to work

- **What happened:** A custom toolbar with five worded filters squeezed the search on a phone and kept every filter in the row.
- **Root cause:** FilterBar had no search slot that took the remaining width and no always-present worded field buttons. A custom row bypassed the existing filter sheet and its phone behavior.
- **Error class:** A missing shared layout contract pushes consumers into fixed rows that crowd their primary control.
- **Guard:** `filter-search.browser.test.ts` pins the search dimensions, spacing, worded editors, quick filter visibility, folding before the preferred width, sheet access, focus in both resize directions, the connected search ref and server/client control rectangles in Chromium and WebKit.
