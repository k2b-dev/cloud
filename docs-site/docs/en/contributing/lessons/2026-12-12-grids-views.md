### keep mobile views and calendar filters in sync

- **What happened:** Offer the same available view kinds in the phone menu and the wide switcher. Retire tile cursors when the query changes and update counts from the same response. Show active calendar filters and the agenda category as text. Keep table settings on wide screens.
- **Root cause:** The table lacked a phone menu, tile pagination reused a previous query cursor and the calendar applied filters without showing them.
- **Error class:** View state out of sync with navigation and pagination
- **Guard:** Browser tests switch kinds with a filter, hold the next query while checking pagination and remove calendar filters without losing the week. The entry mapping test checks the category alongside its colour.
