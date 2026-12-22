### A context drawer lost the controls above its list

- **What happened:** Opening a context column on a small screen hid its tabs, search, and status. A person could see the list but could no longer choose its view.
- **Root cause:** The drawer moved only the scrolling part of the column. Its head and status stayed in the hidden pane.
- **Error class:** A responsive presentation moves one region of a live component and strands its controls in the previous layout.
- **Guard:** `side-sheet.browser.test.ts` exercises a hydrated column as a drawer, sheet, and adjacent pane. It checks tabs, search, input, scroll, nested dialogs, explicit closing, and focus across width changes.
