### A separator resized while another input owned the key

- **What happened:** Enter during text composition could reset a column. A keyboard shortcut could move a workspace boundary, and pressing Escape during a drag left the new size in place.
- **Root cause:** The three separator implementations interpreted keys independently. The older workspace also treated every end of a drag as confirmation.
- **Error class:** A resize gesture overlaps another input or commits after explicit cancellation.
- **Guard:** Browser tests exercise composition, shortcuts, handled keys and Escape on horizontal and vertical separators. The workspace controller tests cancel before and after the first frame and check that wider saved sizes and neighboring defaults survive.
