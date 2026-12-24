### Contact drafts disabled book settings

- **What happened:** A book administrator could see the settings action but could not use it while editing a contact.
- **Root cause:** The directory applied the navigation lock to an independent settings dialog.
- **Error class:** A draft guard prevents actions that preserve the draft.
- **Guard:** `Directory.browser.test.ts` creates a book, starts a draft, opens the settings again and verifies the draft. Deletion remains unavailable until editing ends.
