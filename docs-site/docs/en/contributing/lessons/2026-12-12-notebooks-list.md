### The sidebar could change the main list after a reload

- **What happened:** Sidebar filters overwrote list filters, narrow rows lost actions and titles, and removed notes or files left stale counts. New notes could inherit a reading view.
- **Root cause:** Two controls owned the same parameters. Alternative rows dropped actions, counts read the initial page, and note creation inherited the previous mode.
- **Error class:** Navigation and presentation drift when controls and responsive layouts disagree about the current state.
- **Guard:** `sidebar-filter.test.ts`, `notes-list.browser.test.ts`, `attachments.browser.test.ts`, `page-templates.browser.test.ts` and `note-commands.behavior.test.tsx` exercise separate filters, compact rows, live counts and explicit writing links.
