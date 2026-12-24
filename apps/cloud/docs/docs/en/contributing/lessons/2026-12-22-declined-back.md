### Declining Back lost Forward or the page behind it

- **What happened:** With an unsaved note, contact, setting, document or message open, Back asked to stay. After "Stay", Forward was gone, or the previous entry showed the current page.
- **Root cause:** Islands asked after the browser had already moved to the arriving entry and undid the move themselves, by adding an entry in three apps and by overwriting the arriving one in three.
- **Error class:** An undo after the browser has moved cannot restore history.
- **Guard:** `protectUnsavedInput({ leaves })` asks before the island hears of the move and travels back. `nav-unsaved.engine.test.ts` and the browser tests of Notebooks, Contacts, Spaces, Files and Chat check the entries on both sides; the `app-navigation` check rejects a `listenPopState` handler that adds an entry.
