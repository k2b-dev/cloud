### Wait for the table's selected count before reading it

- **What happened:** The Grids v2 table selection flow failed in WebKit in #5024. The reported CI run passed the selected-count assertion, then failed the page-error assertion with a ResizeObserver notification error.
- **Root cause:** Suspected: layout observation during the filter or selection transition. The test read the count immediately after checking the box, without waiting for the resulting visible state. The original page error did not reproduce in the first unchanged run, so a missing count wait is not a confirmed cause of that error.
- **Error class:** A browser test advances after an input action without waiting for the observable state it asserts.
- **Guard:** `packages/grids/src/frontend/v2/table/table.browser.test.ts` waits for the visible `1 ausgewählt` count before retaining its text assertion. It also retains the selected row's visible action and the empty page-error assertion, so a ResizeObserver error still fails the test.
