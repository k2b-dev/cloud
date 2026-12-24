### A menu opened from a bar took the height of the bar's buttons

- **What happened:** The column menu of a table showed its title and nothing else. In the same table "open" and "delete" stood in two columns, one of them always in sight, and drew a box of their own in the tint of the row.
- **Root cause:** A rule for the children of the filter line (`> *`) set 36 px and one line. An open surface stands in the DOM of the bar it opens from, so the rule cut it to the height of a button. The table took one shortcut per row, so an app built the second as a column.
- **Error class:** A rule for a bar's controls also matches the surface those controls open; a shared part without room for a common need leads an app to rebuild it.
- **Guard:** `table-actions.browser.test.ts` and the Grids table test open the column menu in a real page head and use a check in it. The first one also measures that both shortcuts stand in one cell, show only while the row is in hand, and draw no fill or line under the pointer.
