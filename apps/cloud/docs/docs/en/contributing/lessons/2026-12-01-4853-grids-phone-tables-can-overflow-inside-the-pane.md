### Check phone table cells inside their scroll pane

- **What happened:** A long customer name expanded the Grids preview table beyond its phone pane and clipped invoice amounts in #4853.
- **Root cause:** Automatic table sizing followed the name's intrinsic width; the document itself had no horizontal overflow, so the viewport assertion passed.
- **Error class:** A bounded document hides overflow inside a nested scroll pane.
- **Guard:** The worst-case table browser test asserts both the table's internal width and every amount's visible bounds; phone rows use block layout and nonshrinking amounts keep names in the remaining space.
