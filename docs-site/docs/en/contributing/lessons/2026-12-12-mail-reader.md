### Keep a conversation actionable when only part of it loads

- **What happened:** Note edits disappeared on failure. Some messages looked unfinished, and opening a search hit or an event could leave the reader pointing at another message or without an archive target.
- **Root cause:** The reader closed the note editor before confirmation, inferred loading from missing text and depended on a matching list row. Light backgrounds also persisted in dark mode.
- **Error class:** Losing the active record or its state at a presentation boundary.
- **Guard:** `mail-v2.browser.test.ts` exercises failed and conflicting edits, empty and failed messages, partial failures, dark theme contrast, deep links and archive from an event.
