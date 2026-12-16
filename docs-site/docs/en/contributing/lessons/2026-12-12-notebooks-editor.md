### Changing notes could redirect a comment or cover

- **What happened:** A pending comment could move to a different note, an upload could finish on the wrong page and a second passage selection could erase a draft. Failed editor imports left an inert toolbar.
- **Root cause:** Code read the current note after asynchronous work and cleared drafts without checking which request completed. The preview assumed its editor would load.
- **Error class:** Late results can overwrite newer input when views share mutable state across navigation.
- **Guard:** `NoteCommentsSection.feedback.behavior.test.tsx`, `comments.browser.test.ts`, `note-look.behavior.test.tsx`, `NoteWorkspace.behavior.test.tsx`, and `EditorToolbar.browser.test.ts` cover draft ownership, picker cancellation, retry, and the phone text view.
