### Choosing a destination in an open menu delayed the loading bar

- **What happened:** Selecting a link in a phone menu could leave the page without feedback until the menu finished its own Back action.
- **Root cause:** The link waited for the menu to close before it signalled that the user was waiting. The menu needed to keep control of that history entry, but the loading bar could already start.
- **Error class:** A navigation omits its first asynchronous step from progress.
- **Guard:** `nav.browser.test.ts` holds the menu open, returns through history and then delays the data read. The pending state must cover both steps and clear on completion, cancellation, a later click or page exit.
