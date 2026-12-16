### A field can contribute a display string as well as a submitted value

- **What happened:** A localized money editor displays a comma while form processing needs a decimal point.
- **Root cause:** A named input inside a named custom element can submit both representations.
- **Error class:** Two owners serialize one form field.
- **Guard:** `elements.browser.test.ts` loads the standalone bundle and checks the exact FormData entries, including repeated selections, disabled fields, files and reset.
