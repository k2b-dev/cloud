### A ported grid was one pixel per row higher than its mockup

- **What happened:** The rows of the list editor in a Grids v2 record were 33 px high instead of the approved 32 px, its lines and rings had other colors, the focus ring was round, and a row on the phone was 53 px instead of 49 px.
- **Root cause:** The input in a cell had the height of the whole row, and the line of the cell came on top of it. The mockup has no input in its cells, so its CSS could not show that. The colors went to the nearest token although the approved values differed, a focus rule of the whole record rounded the ring, and small words kept the line height of the row text.
- **Error class:** A port copies the mockup's numbers but nobody measures the built result, so what controls, inherited rules and token choices add stays unseen.
- **Guard:** `record.browser.test.ts` measures the height of each row at 1440 and 390 px and the corner of the focused cell.
