### Keep a focused checkbox mounted when the phone table scrolls

- **What happened:** Selecting the second row of a table on a phone and scrolling to the end in WebKit took the list back to the top. The next batch never loaded.
- **Root cause:** Inserting a spacer before the only retained row briefly detached the focused checkbox. Restoring focus with `preventScroll` still brought it into view in WebKit.
- **Error class:** A change to the virtual window resets the scroll position through focus restoration.
- **Guard:** The phone table reserves the gap above a data row with a margin on the row itself. The checkbox test in `virtual-list.browser.test.ts` checks the scroll position, uninterrupted focus and selection through the next load.
