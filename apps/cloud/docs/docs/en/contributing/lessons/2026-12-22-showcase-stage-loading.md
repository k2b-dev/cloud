### Measure the visible example after it opens

- **What happened:** The component checks sometimes caught a menu in motion. WebKit could run out of time while waiting for the preview frames.
- **Root cause:** A quiet network did not tell the test when the example had mounted or opened its menu. Each variant also started two new browser contexts.
- **Error class:** A timing assumption hides the state the test needs to inspect.
- **Guard:** `examples.browser.test.ts` loads a fresh document for each variant in two fixed windows. It checks the mounted example, waits for the expected dialog or menu and then checks motion, content and width.
