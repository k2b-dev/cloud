### A table lost its row locks when the last editor went away

- **What happened:** Switching to read-only columns kept the current draft. After dismissal the row offered no explanation for the loss of editing, and focus returned to the action that opens the row.
- **Root cause:** Both table and phone layouts displayed row controls only when some column still had an editor. The text of a long cell could also extend underneath a lock because the clipping area included the padding.
- **Error class:** A visible permission state depends on an unrelated control being present.
- **Guard:** `table-head.render.test.tsx` checks the initial read-only table. `editable-table.browser.test.ts` removes the editors while a draft is open and checks the lock, focus return and independent row action. It also checks the space for the lock beside a link and a right-aligned amount.
