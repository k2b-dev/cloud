### Settings could change under a pending save

- **What happened:** A save could erase later edits, leave whitespace marked as unsaved or upload a snapshot to a different destination than the form showed.
- **Root cause:** Editable fields and upload actions did not share the save and refresh state. A successful response updated the baseline alone.
- **Error class:** A form can diverge from the value used by a pending operation.
- **Guard:** `AdminNotebooksAppSettings.browser.test.ts` holds saves and refreshes open, checks disabled fields and uploads, and checks that a confirmed name leaves no pending changes.
