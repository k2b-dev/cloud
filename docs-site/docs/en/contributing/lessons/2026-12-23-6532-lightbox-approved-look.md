### Hold an approved screen with its measurements

- **What happened:** The file viewer showed floating groups of buttons with shadows, commands as words and files as tiles, although a flat viewer with one head and one strip had been approved. Its test suite was green.
- **Root cause:** The browser tests asserted the structure and the class names that the code happened to have. No test named a height, a position or a surface of the approved design, so the tests kept the difference in place.
- **Error class:** A design is approved as a picture, and its tests only describe the implementation.
- **Guard:** `lightbox.browser.test.ts` measures the head, the tools, the strip, the page and the sheet for every kind of file at 1440 and 390 px. It also checks that a file that loads moves none of them.
