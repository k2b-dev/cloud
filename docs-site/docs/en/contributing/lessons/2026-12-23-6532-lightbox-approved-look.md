### Hold an approved screen with its measurements

- **What happened:** The file viewer showed floating groups of buttons with shadows, commands as words and files as tiles, although a flat viewer with one head and one strip had been approved. Its test suite was green.
- **Root cause:** The browser tests asserted the structure and the class names that the code happened to have. No test named a height, a position or a surface of the approved design, so the tests kept the difference in place.
- **Error class:** A design is approved as a picture, and its tests only describe the implementation.
- **Guard:** `lightbox.browser.test.ts` measures the head, the tools and the strip for a picture, a PDF, a Markdown file, a video and a file without a preview at 1440 and 390 px. The page of a PDF, the sheet of a text, the table and the audio player have tests of their own. That nothing moves while a file loads is measured for a PDF only. WebKit runs also showed that an Escape right after a press on a menu closed the whole viewer, because the key landed on the button before the menu had the focus. A test now sends the keys to that button.
