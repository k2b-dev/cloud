### A standalone filter bar drew an extra line above the column labels

- **What happened:** A pane with only a filter bar above its table drew a line above and below the column labels.
- **Root cause:** The rule that joins the closing toolbar to the table matched a status bar or a pair of bars but missed a filter bar on its own.
- **Error class:** A shared spacing rule covered only some of the parts that can fill a slot.
- **Guard:** `table-head-line.browser.test.ts` counts the lines with a standalone filter bar and checks both ways the table can switch to phone rows.
