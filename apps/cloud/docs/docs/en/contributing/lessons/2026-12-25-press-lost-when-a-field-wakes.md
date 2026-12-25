### A press is lost when a field replaces itself

- **What happened:** A press on a select with search sometimes left its list closed, and one browser test failed in CI in WebKit.
- **Root cause:** The server-drawn field was replaced by a new element as soon as the browser was idle. When that happened between pressing and releasing the button, no element received the `click`.
- **Error class:** An element that acts on `click` is replaced at a moment the person does not control.
- **Guard:** `select-search.browser.test.ts` holds the idle callbacks back and replaces the field while the button or a finger is down.
