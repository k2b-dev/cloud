### The all-Spaces calendar showed only the first days of a busy week

- **What happened:** With many Spaces and a full week, the server render of `/app/spaces/calendar` showed only
  the first entries of the week. The rest appeared after the browser read the week again.
- **Root cause:** The Spaces calendar source answers 100 items per page, and every page read the whole visible
  period again: the full week's rows, their tags, assignees and blockers, and the short IDs, about ten statements
  per page. The cost of a week grew with the number of pages times the size of the week, so Core's calendar read
  reached its 2.5 s server-render deadline after the first pages. The page test hid this, because its stand-in
  for Core read only the first page.
- **Error class:** A paged read that re-reads everything before its cursor on each page, so its total cost grows
  quadratically with the result, and a test stand-in that skips the pagination it stands in for.
- **Guard:** `calendar-source-week.integration.test.ts` reads a 100-Space week of 4,004 entries through Core's
  `readCalendarEvents` within the page's deadline and pins one statement per page. The page test's stand-in
  follows every page, and its pin counts one statement per source page.
- **Second error class:** The new one-statement page sorted its single items in a CTE, then joined and appended
  them in the outer `SELECT`, and cut the extra row and took the cursor from the rows as they came. Postgres keeps
  no order through an outer join or `UNION ALL`, so on some plans a page cut the wrong row and its cursor skipped
  meetings at the start of the period. It showed only as a props size that changed from one run to the next.
- **Guard:** The page sorts the rows into the statement's `(at, short ID)` order before it cuts and takes the
  cursor. The page test pins the worst calendar's props to the byte, so a lost entry turns it red.
