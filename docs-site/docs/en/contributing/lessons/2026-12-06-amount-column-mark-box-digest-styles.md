### A column of amounts lines up figures, not only boxes

- **What happened:** In one amount column, money in (a badge) ended its figures 13 px before money out (a mark), and a dated `Digest` entry used four type styles (12/400 date, 13/600 number, 13/500 state, 13/400 sentence).
- **Root cause:** The mark dropped the badge's end padding and border, although the approved direction language gives it the badge's box without its ground. The Digest set a meta date and a 500 state beside the 600 number and the 400 sentence.
- **Error class:** Variants of one value, or roles in one row, are tuned one at a time and never measured together in the place where they share an edge or a baseline.
- **Guard:** `chip-amount-tokens.browser.test.ts` puts badge, mark and plain amounts in one table column, a row end and a row time at 1440 and 390 px in light and dark (rows also right to left) and measures figure ends and box ends; `primitives.browser.test.ts` counts the type styles and the first baseline of every dated Digest entry in its wide, narrow and phone forms with the shipped font, the date on one line. Both run in Chromium and WebKit.
