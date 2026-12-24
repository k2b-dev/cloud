### A long label displaced the sender and preview

- **What happened:** A single long tag left no space for the title or preview of a narrow virtual row. In a wide row it extended outside its column. A text label could wrap beyond the row.
- **Root cause:** The automatic track grew with the tag and the chip could not shrink. A fixed row height alone did not constrain the text.
- **Error class:** Unbounded secondary content takes space from the primary content in a fixed layout.
- **Guard:** `row-marks.browser.test.ts` measures the server and client layouts of a three-line row at five screen widths and in a narrow desktop pane. It checks long tags and text beside icons and an avatar.
