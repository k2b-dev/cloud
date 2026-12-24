### A list lost the alignment between its summary and the adjacent detail header

- **What happened:** Active filters pushed the first line of the logs and streams panes 34 px below the detail header.
- **Root cause:** A search bar with its own row skipped toolbar registration. The pane saw only the summary, lost the pair layout and displayed the taller filter block first.
- **Error class:** A child opts out of layout coordination to express a placement preference.
- **Guard:** `list-filters.browser.test.ts` measures the order of tabs, summary, and search before and after the browser takes over and when the summary changes. The observability browser tests measure the alignment across the two panes.
