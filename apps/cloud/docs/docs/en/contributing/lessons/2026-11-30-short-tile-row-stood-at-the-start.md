### A short row of tiles stood at the start under a centred line

- **What happened:** Grids' first start of an empty base shows one card, "Leere Base", under a centred line. The card stood at the start of the four tracks that `Tiles perRow={4}` lays out, so it sat at the left under a line in the middle.
- **Root cause:** `perRow` fills the row with as many tracks as fit (`auto-fill`). Fewer tiles leave empty tracks at the end, and a `Pane center` centres the block of four tracks, not the tiles in it.
- **Error class:** A layout tested only with a full row; the short row was not one of its states.
- **Guard:** `Tiles` marks a row with fewer tiles than `perRow` (`data-short`). In a `Pane center` those tiles keep the width of a full row and stand in the middle, and on the phone they start at the edge as the line does. `pane-center.browser.test.ts` checks one, two and three tiles at 1440 and 1024 px and one on the phone, in Chromium and WebKit.
