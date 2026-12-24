### The test helper caused the resize error it was blamed on the page

- **What happened:** WebKit reported "ResizeObserver loop completed with undelivered notifications" in a test of a long table. Two pull requests that had not touched the table failed on it at the same time. In a loop, about every third run on the phone's width failed.
- **Root cause:** `settled()` waits for the fonts and then observes the document's box. WebKit can make the fonts ready inside another observer's delivery. The outermost box, first observed there, stays undelivered in that round, and the browser reports it as an error of the page.
- **Error class:** Code that continues after a promise does not know whether it runs inside a resize delivery. This holds for test helpers as well as for components.
- **Guard:** `settled()` observes from a frame. A browser test makes the fonts ready inside a delivery and fails on any reported loop.
