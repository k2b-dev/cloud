### A field editor control must keep its focus while the field changes

- **What happened:** In the Grids v2 field editor, every change of a field made all its controls again. A second key typed into "Name" or a formula was lost, and a colour picked for a choice closed its panel and dropped the focus to the page.
- **Root cause:** The rows were meant to be made once per field and type with `createMemo(on([() => field().id, () => field().type], …))`. `on` runs again whenever a signal its sources read changes, and both sources read the whole field. The formula column's rows had the same shape.
- **Error class:** An `on()` source that reads a whole object stands for one of its parts, so the memo runs on every change of the object.
- **Guard:** The id and the type are memos of their own, so they notify only when they change. A browser test in Chromium and WebKit types two keys into the field's name and into a formula and checks that the same control keeps the focus and both keys. The colour test checks that the focus goes back to the palette button after a pick.
