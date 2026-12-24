### The unsaved bar covered a record's last field

- **What happened:** In the Grids record (#4853) the `UnsavedBar` stood over the last field, "E-Rechnung", whenever the pane was not scrolled to its end. The form was only a little taller than the pane, so the covered row was the first thing a person saw.
- **Root cause:** The bar floated sticky inside the pane's scrolling column. It kept room for itself only at the end of the column, so anything scrolled under its place stayed covered until the very end. The test scrolled to the end before it looked.
- **Error class:** An overlay that floats inside a scroll container and reserves room only at the end of the content, not in the visible area.
- **Guard:** While the bar shows, the pane keeps a room of its own at its bottom and its column ends above it. `unsaved-bar.browser.test.ts` checks at 1440 and 390 px, for a form in sections and for one a `Canvas` draws, that no field in sight is under the bar before scrolling, after focusing the last field and at the end.
