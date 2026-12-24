### Returning from a detail could paint an empty list

- **What happened:** Opening a contact directly on a phone and returning to the directory could show an empty frame before the selected row appeared.
- **Root cause:** A virtual list first mounted behind a detail had no measured window. The resize observer waited until the following frame to measure it even when the caller had already requested a specific row.
- **Error class:** A reveal request crosses a visibility change and misses the first paint.
- **Guard:** The Contacts browser test checks visibility and focus on the first frame. The virtual list and table tests also request a row far outside the previous window and check that focus stays there.
