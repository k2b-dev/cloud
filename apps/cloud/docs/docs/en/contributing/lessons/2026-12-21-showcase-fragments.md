### A topic heading and its example shared a link target

- **What happened:** The link to “Tile buttons” on the Actions and menus page matched both a heading and a preview.
- **Root cause:** Fibel generated the same ID from the heading as the preview used for the recipe name.
- **Error class:** Two parts of a page assign fragment IDs independently.
- **Guard:** `showcase.browser.test.ts` checks the rendered IDs on every topic page for duplicates and keeps the original `tile-buttons` target.
