### Separate browser input from the state it changes

- **What happened:** Chat mark-all-read timed out waiting for a terminal response in WebKit. Two Chromium reports failed at `mountChat` without recording the bootstrap cause.
- **Root cause:** The response deadline started before Playwright finished making the confirm button actionable, sharing five seconds between input and multiple batches. Controlled input and response delays reproduce that failure. The original Chromium trigger remains unknown; those callers discarded the collected boot evidence.
- **Error class:** A browser test shares one deadline across distinct phases and hides client bootstrap failures behind a secondary error.
- **Guard:** The read-all test holds the final batch, proves that clearing the 50 rendered rows leaves one unread chat, then waits for all 51 fixture records. The harness failure guard aborts its script request and throws inside its module, checking that the existing `waitInPage` diagnostic names each cause and closes the failed context. Issue #5432 stays open for the next Chromium failure with this evidence.
