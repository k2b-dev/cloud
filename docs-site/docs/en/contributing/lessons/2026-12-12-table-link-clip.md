### A sized table cell clipped the focus ring of its row link

- **What happened:** Keyboard focus on the first word of a row lost its left edge. A long name also lost the right edge.
- **Root cause:** The cell clipped text where the ring began. A long inline link kept the width of all its words beyond the ellipsis.
- **Error class:** A text overflow boundary also clips a descendant's keyboard indicator.
- **Guard:** `table-mark-centre.browser.test.ts` measures both sides of the focused link against its clipping line at two widths and checks that the text and row stay in place.
