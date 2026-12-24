### The month's first picture guessed its rows and changed them after hydration

- **What happened:** The month view of the `@k2b/ui` Calendar sent three rows per cell from the server and drew the real number only after the browser had measured the cells. In Spaces at 1440 px a crowded day first showed two entries and "+N", then four: the content changed under the reader after load.
- **Root cause:** The row count came from a `ResizeObserver` reading the cell height. The server cannot know that height, because the rows share the visible height of the grid, so it used a fixed default.
- **Error class:** A server picture that depends on a browser measurement; the first render and the hydrated render differ.
- **Guard:** `planMonthWeek` plans every row count once, and container queries in `content-parity.css` pick one from the cell's own height, so nothing is measured. `calendar-month-hydration.browser.test.ts` compares the server's picture with the hydrated one at 1440 and 390 px and pins a bar, three entries and "+4" for a crowded day in a cell with room for five rows. `calendar-month-layout.test.ts` checks that each container query asks for the height its rows and gaps need.
