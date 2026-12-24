### A windowed table scrolls itself only when it fills its pane alone

- **What happened:** In the Pulse admin, a windowed `Table` placed directly in a pane between sections shrank to its
  column head on the desktop. Its own scroll box got only the 66 px the sections left. #6108 worked around it with a
  section around the table.
- **Root cause:** `v2.css` made every `.k2-scroll > .k2-table-scroll[data-virtual]` its own flexible scroller, and the
  virtual engine took that box as the scroller. Both assumed that a windowed table is the only content of its pane.
- **Error class:** A layout rule for one placement (the list that fills the page) applies to every placement that
  matches its selector. The stylesheet and the script each decided on their own which element scrolls.
- **Guard:** The stylesheet alone decides: `v2.css` grows a windowed table into a scroller of its own only when it is
  the first and the last content of the pane's column, beside only the pane's slots, its phone form, a floating bar or
  hidden words. The engine takes the table as its scroller only when that rule grew it, so the two cannot disagree.
  `packages/ui/src/v2/table-flow.browser.test.ts` checks both placements at 1440 and 1024 px, as the server sent them
  and mounted: the table beside sections flows with the pane and still draws only the rows in view, and the table alone
  scrolls itself.
