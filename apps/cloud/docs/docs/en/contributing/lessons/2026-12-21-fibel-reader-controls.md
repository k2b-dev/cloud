### The documentation sidebar changed width on UI pages

- **What happened:** Switching from an API page to a UI topic moved the reading area. On a phone, Escape left the navigation open.
- **Root cause:** The UI catalog still set its own sidebar width. The menu listened only for clicks.
- **Error class:** A collection overrides the shared navigation layout or omits a keyboard path.
- **Guard:** The reader tests in `reference.browser.test.ts` compare the sidebar across all four collections. They close search and navigation separately and check where focus returns. They also check that copying a group link leaves the group closed.
