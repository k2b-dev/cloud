### A table grip moved a different edge

- **What happened:** Dragging a column boundary after the flexible column left the grip in place and changed an earlier column.
- **Root cause:** Both the hydrated table and the server attachment always resized the preceding column. The flexible column absorbed the change on the same side of the grip.
- **Error class:** A resize control targets the wrong side of a flexible layout.
- **Guard:** `packages/ui/src/v2/persist-widths.browser.test.ts` measures both edges, the neighbouring widths and the result of a reload, an arrow key and a reset on both rendering paths.
