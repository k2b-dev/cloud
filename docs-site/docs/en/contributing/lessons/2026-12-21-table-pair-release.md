### Columns moved again when the grip was released

- **What happened:** Dragging a grip by 32 px could widen a third column by 16 px on release. In a narrow table the grip could also jump when a neighbor reached its declared default.
- **Root cause:** A resized column still shared spare room with columns that had no width. A saved width equal to its default also lost its priority over automatic widths.
- **Error class:** A committed layout loses a constraint used in the preview.
- **Guard:** `table-columns.browser.test.ts` compares every column during the drag, after release, on server reload and after hydration. `persist-widths.browser.test.ts` checks the same priority in an attached server frame.
