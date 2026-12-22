### A signature stroke disappeared when the preview changed width

- **What happened:** A stroke added near the top of the phone preview disappeared on returning to the tablet.
- **Root cause:** The SVG kept the first drawing area's aspect ratio. The phone exposed space outside the original `viewBox` where a new stroke could start.
- **Error class:** A resizable drawing surface accepts input beyond the bounds it preserves.
- **Guard:** The iPad showcase browser test draws at two widths, checks that every stroke fits after switching back and verifies that undo restores the original `viewBox`.
