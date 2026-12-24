### File previews lost the top and bottom of the page

- **What happened:** Markdown files in the grid showed two vertical strokes. A document preview could lose the horizontal edges of its page.
- **Root cause:** The miniature used the full height of a clipping container. A shadow drew its outline outside that container.
- **Error class:** A preview draws outside its allocated space.
- **Guard:** `Selection.browser.test.ts` measures the space around each page, checks that photos stay square and verifies that the Markdown tile uses a symbol on desktop and phone.
