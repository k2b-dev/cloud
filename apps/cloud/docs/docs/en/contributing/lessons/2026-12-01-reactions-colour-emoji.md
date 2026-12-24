### The picker used the body font for emoji

- **What happened:** Many faces in the v2 emoji picker appeared as monochrome outlines while other emoji were colourful.
- **Root cause:** The grid inherited the body font, which supplied monochrome glyphs ahead of the colour emoji fallback. The shared dataset already includes VS16 for text-default code points.
- **Error class:** A text font overrides emoji presentation.
- **Guard:** reactions.browser.test.ts checks the emoji font stack and supported presentation property for every cell, samples actual coloured pixels in first-row and text-default emoji screenshots, and checks that picking preserves the data value in Chromium and WebKit.
