### A click waited for the document its own test held back

- **What happened:** "creating a notebook stays busy after success until the destination document arrives" timed out after 30 seconds in a merge group (#5205). The click had been done; Playwright was "waiting for scheduled navigations to finish".
- **Root cause:** The test keeps the destination document back until it has read the busy dialog. Playwright's `click()` also waits for a navigation that the click starts. Usually the navigation began after the click had returned; on a busy runner it began before, so the click waited for a document that only a later line releases.
- **Error class:** A test waits for something that its own later step releases.
- **Guard:** The click uses `noWaitAfter: true`, as the tests in Venue, OAuth and the sign-in pages that keep the next document away already do. Convention for reviews: an action whose navigation the test holds back, aborts or answers with 204 passes `noWaitAfter: true`.
