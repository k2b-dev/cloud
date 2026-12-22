### Keep a table in its surrounding scroll area when a row extends past the edge

- **What happened:** Opening and closing the last template in Files caused WebKit to render all 100 rows even though the same 18 rows remained visible.
- **Root cause:** The horizontal scroll area was as tall as the table. Two extra pixels of scroll height made the virtual list use that entire area as its vertical viewport.
- **Error class:** A child extending past the edge of a container changes which element owns scrolling.
- **Guard:** The browser test in `virtual-list.browser.test.ts` adds an overhang and checks that the surrounding pane still controls the visible rows. It then limits the table height and checks scrolling inside the table.
