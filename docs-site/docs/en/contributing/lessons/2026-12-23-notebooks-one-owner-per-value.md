### Notebooks kept a second copy of what the reader had chosen

- **What happened:** Back in Book skipped the last subpage of a chapter. Closing Links returned to an older version. Sidebar filters changed the note list. A cover upload could finish on another note, a second passage comment replaced the first draft, and a snapshot could go to a destination the form no longer showed.
- **Root cause:** Two places held the same value. Return links and counts kept what the page had loaded with, the sidebar and the list shared one address parameter, and finished requests wrote to whatever was open by then.
- **Error class:** A copy of a value that can still change is used after the original has moved on.
- **Guard:** `book-pager.test.ts` walks nested pages in both directions. `VersionsWorkspace.behavior.test.tsx` and `sidebar-filter.test.ts` check the addresses. `note-look.behavior.test.tsx` and `comments.browser.test.ts` finish an upload and a draft after the note changed. `notes-list.browser.test.ts` and `attachments.browser.test.ts` remove rows from a loaded list. `AdminNotebooksAppSettings.browser.test.ts` holds a save open and checks the fields and the upload.
