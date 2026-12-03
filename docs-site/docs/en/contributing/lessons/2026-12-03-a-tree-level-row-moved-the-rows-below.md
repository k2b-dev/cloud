### A tree level's row of more moved the rows below it

- **What happened:** In a `Table` tree, a level whose next page failed shrank its row of more from the three rows it held while loading to one status line, and every row below it moved up. In a table with marks (Files' folder levels) the loading row was also 5.5 px taller than its room on the server's page, so the rows below moved once more when the page came alive.
- **Root cause:** The failed height came from the table's tail, which has nothing below it (`virtualTailHeight`), and a level's row reused it. The rule that gives a table with marks its cell padding was more specific than the row of more's `padding: 0`, so the loading rows stood lower than their room and the cell grew.
- **Error class:** A row that holds the room of rows still to come, in the middle of a list, changes its height between its states, or its content outgrows that room.
- **Guard:** `tree.browser.test.ts` checks that a level's failed row of more keeps three rows and that its failure fills them, and that its loading rows fill exactly its room, also in a table with marks.
