### Group actions need a place in the list

- **What happened:** A grouped phone table exposed a button directly under a list. A grid of tiles had the same problem.
- **Root cause:** A presentational wrapper removed the heading from the accessibility tree but left its interactive children in the list.
- **Error class:** A visual separator becomes interactive without gaining the semantics its parent requires.
- **Guard:** `virtual-list.browser.test.ts` checks the list with axe and verifies positions and selection after collapsing a group. `article-table.browser.test.ts` checks the same roles in tiles with a separate link.
