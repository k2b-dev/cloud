### Keep the table height stable during a refresh

- **What happened:** Loading a second result in a virtual table of 120 rows made the desktop table grow from 4,836 to 8,636 pixels. On the phone, 120 skeleton rows replaced 20 rendered rows.
- **Root cause:** The table drew one skeleton row per loaded record while the desktop window also kept its spacer for rows outside the view.
- **Error class:** A loading state bypasses virtualization and counts hidden rows twice.
- **Guard:** `table-loading-groups.browser.test.ts` compares the height, row count and individual row heights before and during a refresh on both desktop and phone.
