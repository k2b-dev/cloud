### A failed additional page must remain visible beside the loaded rows

- **What happened:** Loading more shifts in the Venue sign-up dialog could fail without showing a reason or a retry. The already loaded shifts stayed visible, so the failed request was easy to miss.
- **Root cause:** The dialog showed its failure state only when no page had loaded. It never rendered the infinite query error after a successful first page.
- **Error class:** Retained successful data hides a later read failure.
- **Guard:** `VenueScreens.browser.test.ts` rejects an additional page, checks its visible retry and retained rows, then retries successfully. It also checks the counts of appended loading rows, successful and failed server snapshots without hydration requests, and a quiet settings read that preserves the form and focus. Further browser regressions hold retries open to check their placeholders, derive append counts from the last page, and reject a Settings menu toast retry that could replay an obsolete shift snapshot outside the write guard. The `v2-data-pattern` check prevents hand-made busy state beside transports.
