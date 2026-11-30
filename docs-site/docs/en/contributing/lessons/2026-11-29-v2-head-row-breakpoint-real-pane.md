### A list head never reached one row at 1440 px beside the sidebar

- **What happened:** A v2 list pane's head and toolbar joined into one row only from 1200 px of pane. Beside Cloud's shell (66 px) and an open sidebar (248 px and its line), a 1440 px window gives the pane 1125 px, so Spaces, Grids and Mail list heads stayed in two rows where the approved mockups draw one.
- **Root cause:** The breakpoint was chosen and tested on a fixture without a sidebar (a pane of window minus 66 px), not on the pane width an app actually has.
- **Error class:** A container breakpoint derived from a fixture's width instead of the real widths of the screens it serves.
- **Guard:** `head-block.browser.test.ts` checks the panes of a 1440 px window (1125 px, one row) and a 1366 px window (1051 px, two rows) with the sidebar open, and the stylesheet comment states how 1080 px follows from them.
