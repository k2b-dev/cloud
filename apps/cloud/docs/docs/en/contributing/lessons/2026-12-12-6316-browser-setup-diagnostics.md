### Browser teardown hid the time spent setting up a context

- **What happened:** A Notebooks test reached Bun's five-second deadline. Playwright then reported a closed browser while opening the page.
- **Root cause:** Teardown closed the browser while the test was still waiting. The harness kept no timings for the completed setup steps. In a reproduction, delaying the last context init script left only 81 milliseconds for the page to open and produced the same error. The original CI log cannot identify which step was slow.
- **Error class:** A teardown error masks the stalled step.
- **Guard:** The delayed context setup test in `packages/ui/test/browser.browser.test.ts` closes the browser during page creation. It checks that the error names the delayed script, the pending page request, their durations, and the close events.
