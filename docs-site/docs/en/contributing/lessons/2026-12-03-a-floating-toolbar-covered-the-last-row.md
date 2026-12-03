### A floating toolbar covered the last row of its column

- **What happened:** An app's own floating toolbar (`k2-floatbar`) over a v2 pane covered the last rows. Scrolled to the end, the last row stayed under the bar on the desktop and on the phone. Valentin: "immer wenn es eine toolbar gibt ... dann sollte die seite hoch genug wegscrollen".
- **Root cause:** `SelectionBar`, `UnsavedBar` and `ActionBar` each keep room at the end of their column, but `k2-floatbar` only gave the look. The app had to place its bar itself, so nothing reserved the room under it.
- **Error class:** An element that floats over a scrolling column without room at the column's end.
- **Guard:** A `k2-floatbar` placed last in a `Pane` now stands in the column's flow, sticky at the bottom, like the `ActionBar`. `bar-room.browser.test.ts` checks each floating bar in a pane, a split and after a canvas, at 1440 and 390 px. Scrolled to the end, the last row must stand above the bar, and the bar's coming must move no row in sight.
