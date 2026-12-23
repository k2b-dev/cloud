### A blank explanation hid a table lock and the draft actions

- **What happened:** An edit button appeared on a locked field. When an application withdrew write access during an edit, a blank reason hid the warning and the option to copy the draft.
- **Root cause:** The editor treated any string as a lock. Rendering depended on whether the string contained text. The same test hid errors without a message.
- **Error class:** A permission or error state depends on the presence of display text.
- **Guard:** `table-head.render.test.tsx` checks the initial locks for a cell, a row and a column. `editable-table.browser.test.ts` checks the fallback message, correction, access loss, copying and focus on desktop and phone.
