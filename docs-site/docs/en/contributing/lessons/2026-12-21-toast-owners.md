### Undo reached the older toast

- **What happened:** Two islands without a Workspace showed their messages in the same place. `Ctrl+Z` ran the older action. Identical reports also appeared twice.
- **Root cause:** Each island created a separate region with its own sequence of ids and its own keyboard listener.
- **Error class:** A document-wide action depends on the order in which components mounted.
- **Guard:** `toast-action.browser.test.ts` loads two independent bundles, checks the gap between messages and the newest Undo, then removes the first island while the second still offers Retry. It also checks who owns a repeated report and whether a late reply can restore a stale action.
