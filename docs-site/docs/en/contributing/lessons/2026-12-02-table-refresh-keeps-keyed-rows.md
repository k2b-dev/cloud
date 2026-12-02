### A table refresh replaced rows that still had the same keys

- **What happened:** Quiet refreshes replaced every plain v2 Table row, dropping keyboard focus and closing row menus, including in the phone form.
- **Root cause:** Plain tables reused an item only while its row object and index stayed identical. New response objects replaced the items, while index-based cell lookup assigned stale values after a reorder. Rebuilding cell wrappers also replaced focused controls inside surviving rows. Virtual focus retention followed the old index when a keyed row moved outside the window.
- **Error class:** Collection identity tied to response objects or positions instead of stable domain keys.
- **Guard:** `table-keyed-rows.browser.test.ts` compares row and control identity, focus, menu visibility, refreshed values, selection, addition, removal and reorder in desktop and phone tables, with and without virtualization. It also checks focused rows retained outside the window and preserves unkeyed remount behavior. The virtual-list and persist-widths suites guard recycling, bounded rendering and column widths.
