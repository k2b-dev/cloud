### Controls crowded the line under tabbed heads

- **What happened:** A 36 px button or search field in a 56 px head had 17 px above it and only 2 px below it. On a phone the folded search touched the line.
- **Root cause:** The tabs aligned the other controls to a 40 px strip at the bottom of the head. The strip ignored the extra space above it.
- **Error class:** Aligning controls inside a smaller box than the visible row.
- **Guard:** `head-controls.browser.test.ts` measures both gaps up to the hairline in Chromium at 1440, 1280, 1024 and 390 px. They must match within 1 px and leave at least 3 px below each control, including when search opens.
