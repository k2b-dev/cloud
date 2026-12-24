### Failing routes appeared one column to the right of their headers

- **What happened:** In the operations overview, the route appeared under App and the error rate had no header.
- **Root cause:** The hover tint used `tbody tr::before`. Browsers wrapped the pseudo-element in an anonymous cell at the start of every data row, even before hover.
- **Error class:** Generated content on a table row changes the column layout.
- **Guard:** `OverviewScreen.browser.test.ts` compares the left and right edges of every data cell with those of its header at viewport widths of 1440 and 1024 pixels. It also checks that the hover tint reaches both gutters without moving the cells.
