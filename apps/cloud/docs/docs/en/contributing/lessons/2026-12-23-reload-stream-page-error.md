### A tool's own request must not count as an error of the page

- **What happened:** Browser tests of the documentation failed at random in WebKit with "EventSource cannot load /_ssr/_reload due to access control checks."
- **Root cause:** WebKit refuses every load that starts while a page waits for its next document. `pageErrors()` knew that report for `fetch` and `XMLHttpRequest`, but the development server's reload stream is an `EventSource` and also opens after a click.
- **Error class:** A test harness that blames the page for requests of the tools around it.
- **Guard:** `packages/ui/test/browser.browser.test.ts` leaves a page while the reload stream and an application stream open: the first is ignored, the second is still reported.
