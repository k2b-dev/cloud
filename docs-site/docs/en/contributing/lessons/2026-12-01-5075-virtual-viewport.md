### Virtual paging must use the actual viewport and a coherent page sequence

- **What happened:** Tables inside sections or dialogs mounted every row and drained pages; tree tails above the reader still loaded. Query changes could retain an old cursor, and failed restoration could leave a blank viewport.
- **Root cause:** Horizontal overflow was mistaken for a vertical scrollport, prefetch checked only its upper edge, the UI duplicated query-owned page state, and restoration had no failure exit.
- **Error class:** Incorrect viewport ownership and incomplete asynchronous state transitions.
- **Guard:** The review regression cases in `packages/ui/src/v2/virtual-list.browser.test.ts` cover sections, dialogs, document scrolling, both prefetch edges, query source changes, failed restoration, empty first pages, explicit tree virtualization, and partial selection.
