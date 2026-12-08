### A jump to the end of a windowed list stopped short of it

- **What happened:** In WebKit, one jump from the top of a windowed table of wrapping rows to its end stopped about 15 to 20 px short of the last row (#5966).
- **Root cause:** The rows the jump drew at the end stood taller than the scale of the first rows said. Once they were measured, the end moved down by the difference. The window engine keeps the row at the top of the view in place when heights change, so the view stayed where the old end had been. Asked of the page instead of the engine, "is the view at the end" was already false, because the page drew the taller rows before the engine laid them out.
- **Error class:** A view that stood at a list's end loses it when only the heights of the drawn rows change.
- **Guard:** `packages/ui/src/v2/table-virtual-wrap.browser.test.ts` jumps from the top of a fresh table straight to its end and needs the last row at the view's foot, within a pixel; it failed in WebKit before the fix. The engine (`behavior/virtual.ts`) now takes a view that stood at the end it laid the list out with, while the rows and the end stayed the same, to the furthest offset once the window stands.
