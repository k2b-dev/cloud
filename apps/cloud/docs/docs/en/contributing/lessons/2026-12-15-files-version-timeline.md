### A file change appeared twice in the details panel

- **What happened:** The latest upload appeared in both Versions and History. An overwrite could also offer a restore directly from its activity row.
- **Root cause:** The inspector rendered the version list and activity separately. Each section chose its own actions for the same file.
- **Error class:** Duplicate presentation and inconsistent confirmation for one operation.
- **Guard:** `history-workspace.behavior.test.tsx` checks that only a matching revision joins the current version and that a restore sends the selected ID and displayed revision after confirmation. `History.browser.test.ts` checks keyboard focus, cancellation, and recovery after a conflict.
