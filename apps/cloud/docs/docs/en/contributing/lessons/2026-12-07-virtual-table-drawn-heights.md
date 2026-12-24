### A windowed table placed wrapping rows by their estimate

- **What happened:** On the phone, the rows of a `Table virtual` jumped by up to about 110 px while a person scrolled. Rows whose cells wrapped stood taller than the table's estimate of 40 px (#5962).
- **Root cause:** `Table` gave the window engine fixed heights per item kind and never measured what it drew. As rows left the window above the view, the spacer before the window grew by the estimate, not by the rows' real height. `VirtualTableBody`, on the same engine, measured its rows from the start, so the two windowed tables behaved differently.
- **Error class:** A windowed list places drawn items by an estimate instead of by their drawn height.
- **Guard:** `packages/ui/src/v2/table-virtual-wrap.browser.test.ts` scrolls a windowed table of wrapping rows at 390 px down and back. Every row in view must move by exactly the scroll, and a jump to the end must put the last row at the view's foot. `Table` now measures its drawn rows and group heads, as `VirtualTableBody` does.
