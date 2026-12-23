### Row actions had no column heading

- **What happened:** A screen reader could name each action in a table but had no heading for its column.
- **Root cause:** The narrow header cell was empty. Hiding the entire header also removed the only label for the selection column.
- **Error class:** A table loses an accessible name when a visual label or control disappears.
- **Guard:** `article-table.browser.test.ts` runs the axe `empty-table-header` rule and checks the German column name. `table-head.render.test.tsx` checks both names in the server HTML when the header is hidden.
