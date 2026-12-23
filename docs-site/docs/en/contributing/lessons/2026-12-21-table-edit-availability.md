### A table offered another edit while the current draft blocked it

- **What happened:** A conflict notice partly covered an edit button in the next row. Assistive technology still announced that button as available, although pressing it could only return focus to the draft.
- **Root cause:** The editor intercepted outside presses. The other cells and the phone view had no way to tell when that restriction applied.
- **Error class:** A control advertises an action that an interaction guard prevents.
- **Guard:** `editable-table.browser.test.ts` checks the direct switch from an unchanged field, a click outside a changed draft, save failures, retry, discard and phone controls. It also checks target size with `axe-core` while the conflict notice is open.
