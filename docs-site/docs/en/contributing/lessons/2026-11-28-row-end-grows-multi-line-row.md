### The end of a row of two or three lines grew the row

- **What happened:** A v2 `Row` of three lines with an `end`, such as the "…" of its menu, was 80 px instead of 72 px, and a row of two lines 60 px instead of 52 px. Mail's row "…" could not ship, and in Safari, which has no Shift+F10, that "…" is the only way to the row's menu by keyboard.
- **Root cause:** The end stands in the grid track of the second line (16 or 20 px). Its button of 28 px made that track 28 px high. Only a row of one line had a rule that let the end reach into the row's padding.
- **Error class:** A control placed in a text track of a fixed-height layout grows the track and with it the whole row.
- **Guard:** `row-end-height.browser.test.ts` compares rows of two and three lines without an end, with the "…", with a time and the "…", and with the "…" shown on hover, at 1440 and 390 px in Chromium and WebKit. A deed with its words keeps the taller row of the mockup, which `primitives.browser.test.ts` pins.
