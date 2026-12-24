### Check the visible copy confirmation in the run details

- **What happened:** The test stopped before it could close a run and check the Back button. It found two copies of the confirmation after copying the details.
- **Root cause:** The toast and the live region both contained the same sentence by the time the test read the page.
- **Error class:** A text selector matches both visible feedback and its screen reader announcement.
- **Guard:** `AiInsight.browser.test.ts` checks the message inside the visible toast. Chromium also checks the run ID on the clipboard.
