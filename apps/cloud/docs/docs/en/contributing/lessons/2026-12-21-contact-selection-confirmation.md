### Contact navigation published an unconfirmed address book

- **What happened:** Switching address books changed the panel context while the new list was still loading. Opening another contact gave no immediate navigation feedback.
- **Root cause:** The directory derived its panel reference from the requested address. Its own list and detail requests ran outside the page transition.
- **Error class:** A local navigation publishes a resource before the read confirms it.
- **Guard:** `Directory.browser.test.ts` holds both reads open, checks the progress indicator and previous reference, and verifies the result after selection, cancellation, retry, and access loss. Background counts stay quiet.
