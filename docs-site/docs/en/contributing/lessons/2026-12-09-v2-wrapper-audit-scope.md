### A layout audit missed wrappers in library and platform fixtures

- **What happened:** The new wrapper check passed its audit of 69 application suites, then CI found forms hiding field spacing in a UI fixture and a span hiding a row-end button's edge alignment in the permission editor.
- **Root cause:** The audit explicitly excluded the UI, Cloud and editor packages. The forms interrupted Section-to-Field rules; the span existed only to track focus and interrupted Row-to-Button rules.
- **Error class:** A consumer audit was mistaken for coverage of every consumer, including shared platform UI and library fixtures.
- **Guard:** `wrappers.browser.test.ts` pins the missing field gaps and button edge alignment. `color-swatches.browser.test.ts` and `PermissionEditorV2.browser.test.ts` exercise the repaired markup in Chromium and WebKit. Forms enclose the workspace, and focus tracking observes the button without wrapping it.
