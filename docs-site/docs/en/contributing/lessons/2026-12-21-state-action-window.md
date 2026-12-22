### Importing a dialog required a browser window

- **What happened:** A test that opened a dialog failed before it could create its DOM. A toast test also failed when it loaded the dialog during cleanup.
- **Root cause:** The shared error boundary imports an inline action. Compiling its click handler with event delegation caused Solid to register a document listener as soon as the module loaded.
- **Error class:** A shared component performs a browser operation at import time.
- **Guard:** `dialog-late-announce.behavior.test.ts` imports the dialog before creating a window. The browser tests for inline actions activate the action by keyboard and verify that it ignores further input while busy.
