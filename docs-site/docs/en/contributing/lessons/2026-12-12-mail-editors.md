### Protect the version a person is editing

- **What happened:** A save could drop newer typing or overwrite a concurrent change. A failed next page could hide earlier results.
- **Root cause:** The editor accepted input during a save and adopted a new revision without its content. A single failure state replaced the entire list.
- **Error class:** Asynchronous results applied to a different editing or paging state.
- **Guard:** `MailComposeSettings.browser.test.ts` holds saves open and simulates conflicts. `MailboxSettingsDialog.behavior.test.tsx` fails a later page and checks the retained rows and retry.
