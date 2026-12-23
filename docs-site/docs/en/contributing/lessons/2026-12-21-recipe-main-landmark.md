### Recipe pages lacked a main landmark

- **What happened:** A screen reader could not jump to the main content on a standalone Fibel recipe page. Headings and controls such as the period filter sat outside any landmark.
- **Root cause:** The recipe filled the viewport, but its page used a generic container. A workspace can also be embedded inside an existing main landmark, so it cannot supply the page landmark itself.
- **Error class:** A standalone page omits document structure normally provided by its host.
- **Guard:** `recipe-tables.browser.test.ts` checks the initial HTML. `topics.browser.test.ts` checks that every hydrated recipe state has a single main landmark containing its workspace.
