### A table cell hid the person it led with

- **What happened:** A v2 `Table` column with `avatar` drew the person as a decorative avatar in every cell. In a column whose words say only when, such as who changed a file and "heute, 09:42", a screen reader announced the time without the person (#5364).
- **Root cause:** `content.tsx` rendered `<Avatar decorative />` for every avatar cell, which is right only when the cell's words already hold the name.
- **Error class:** A part marks an image decorative on the assumption that its neighbour says the same, without checking it.
- **Guard:** The cell checks its own words. Where they hold the person's name, the avatar stays decorative; where they do not, it carries the name (`role="img"` with its label). `table-avatar-name.browser.test.ts` reads the cells' accessible names in both cases in Chromium and WebKit, and checks that the server's markup hydrates unchanged. The test failed on the previous code.
