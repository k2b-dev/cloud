### The Spaces Kanban board kept its own columns after a move

- **What happened:** After a card move on the Spaces Kanban board, the board kept showing the columns it drew for the move. Later column reloads, such as another person's rename or move, reached the column queries but not the screen until the board mounted again (#1388).
- **Root cause:** The board shows its own copy of the columns while a write is under way and prefers it over the loaded columns. A confirmed move refreshed the columns but never released the copy; only a failed move and a completion did. The move's last redraw also runs inside a view transition, which can apply after a fast refresh and draw the copy again.
- **Error class:** An optimistic copy of loaded data that a confirmed write never releases, so later loads stay hidden behind it.
- **Guard:** `kanban-board.browser-suite.ts` moves a card, then reloads the columns with another person's rename and expects the board to show it. The test failed on the code before the fix. The browser fixture now keeps moved cards where the move put them, as the real route does, so released columns show the move.
