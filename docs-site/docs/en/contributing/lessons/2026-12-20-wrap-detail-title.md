### A detail header moved its download into the menu before the title wrapped

- **What happened:** The Mail administration page hid the download button on a phone even though the subject fit on two lines beside the button.
- **Root cause:** The bar measured the full title on one line. The detail header allowed two lines on screen, but the fold decision used only the first.
- **Error class:** A responsive measurement ignores the space that the final layout allows for wrapping.
- **Guard:** `bar-fold-still.browser.test.ts` checks the same action with short, two-line, and longer titles at fractional widths. `mail-admin.browser.test.ts` keeps the download in the header on the desktop and phone.
