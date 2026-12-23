### An expanding input sat out of line with the other fields

- **What happened:** An input with one initial text row measured 40 px on both desktop and phone. Adjacent fields measured 36 px and 44 px respectively.
- **Root cause:** The text area inherited the fixed, uneven padding of a three-line field at every screen size.
- **Error class:** A control with a responsive height used fixed spacing for its initial state.
- **Guard:** `field-row.browser.test.ts` checks the single-line height and vertical centering before and after mount, then adds a line and removes it again.
