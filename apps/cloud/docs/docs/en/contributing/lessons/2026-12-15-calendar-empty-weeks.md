### Empty weeks left the day calendar stuck at the end

- **What happened:** The calendar showed 240 empty days in one row. Scrolling to the end left the reader looking at the same row and a hint to keep scrolling.
- **Root cause:** Every empty week joined the same row. Its count grew while its height stayed constant. A reader at the edge could no longer scroll to trigger another load.
- **Error class:** Pagination without visible progress.
- **Guard:** `calendar-days.browser.test.ts` checks that an empty week adds scroll room at either end, that loading stops without further input, and that keyboard and touch still work when all days fit on screen. `calendar-days.test.ts` checks both week starts across New Year.
