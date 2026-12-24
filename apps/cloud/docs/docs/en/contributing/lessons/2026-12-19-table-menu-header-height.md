### Sticky Group Headings Slipped Under the Column Headings

- **What happened:** In tables with row menus, the column headings covered part of the group heading during scrolling.
- **Root cause:** Row styles for icons and two-line grids also sized the empty menu cell in the table head. The head grew taller than the 36 pixels reserved for it.
- **Error class:** A CSS rule assumes that every `td` belongs to a data row.
- **Guard:** A browser test in `virtual-list.browser.test.ts` measures both heading heights and the gap between them after scrolling down and again at the end of the table.
