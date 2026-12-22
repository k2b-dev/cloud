### Address book administration kept a separate table

- **What happened:** The contact book list still used the old table and put its single access action inside a menu on each row.
- **Root cause:** The administration page and the directory had separate entry points. The tests mounted the menu without its table.
- **Error class:** A secondary page retains a legacy control after a shared UI change.
- **Guard:** `AdminBookActions.behavior.test.tsx` opens permissions through the actual table. It checks search and paging, saving, retry, and leaving during a request or a partial save.
