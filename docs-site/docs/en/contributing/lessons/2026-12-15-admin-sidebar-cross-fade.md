### A page transition blocked the next admin sidebar click

- **What happened:** Switching quickly between Groups and History in Code administration could lose every second click. The URL and the current link already showed the previous choice.
- **Root cause:** During the document cross-fade, the browser sent the next click to `<html>` even when the sidebar island had already mounted.
- **Error class:** A visible navigation target cannot receive input during a transition.
- **Guard:** `packages/cloud/src/ssr/AdminLayout.v2.browser.test.ts` checks what receives a pointer at the centre of the next link when the new document appears. A normal Playwright click waits for the transition to finish and hides the failure.
