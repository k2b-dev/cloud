### A disabled segmented control still opened its links

- **What happened:** With an address on every option, a disabled control still accepted navigation by pointer and keyboard.
- **Root cause:** The anchor carried `aria-disabled` and kept its destination. Browsers still follow a link with that attribute.
- **Error class:** A disabled state changes the appearance and accessibility tree without disabling native behaviour.
- **Guard:** `segmented.browser.test.ts` checks the native destination, accessible names, current option and geometry while disabling and re-enabling a group. It verifies that the disabled links reject focus and Tab skips them.
