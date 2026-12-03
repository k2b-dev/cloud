### Separate a reaction chip's visible size from its touch target

- **What happened:** Emoji touched their counts, and reaction chips became large bubbles on touch screens.
- **Root cause:** Emoji and count shared one text wrapper without spacing; a 44 px touch target was implemented by enlarging the visible chip.
- **Error class:** Control content spacing and hit areas were mistaken for visible control geometry.
- **Guard:** `reactions.browser.test.ts` measures the 4 px content gap and tests visible size, extended hit areas and adjacent target boundaries on mobile and wide touch screens in Chromium and WebKit.
