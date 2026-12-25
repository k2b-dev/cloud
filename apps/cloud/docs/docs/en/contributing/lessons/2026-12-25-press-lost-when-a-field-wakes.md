### A press is lost when a field replaces itself

- **What happened:** A press on a select with search sometimes left its list closed, and one browser test failed in CI in WebKit. In a dialog, a tap could also close the whole dialog.
- **Root cause:** The server-drawn field was replaced by a new element as soon as the browser was idle. Between pressing and releasing a mouse button, no element then received the `click`. After a tap the `click` comes later than `pointerup`, and a dialog takes a pressed element that left the page before that for a press beside itself.
- **Error class:** An element that was pressed is replaced before the press's `click` is over, at a moment the person does not control.
- **Guard:** `select-search.browser.test.ts` holds the idle callbacks back and replaces the field during a press, with mouse and touch, on a plain page and in a dialog.
