### Two Filters Could Extend Beyond a Narrow Column

- **What happened:** A second filter ended 55 pixels outside a 336-pixel toolbar in a desktop window.
- **Root cause:** The three-filter threshold controlled both the position of the toolbar and wrapping inside it.
- **Error class:** A child assumes that a wide viewport means a wide parent.
- **Guard:** A browser test checks two long filters and a result count at 336 pixels, then widens the same column and checks that both filters share a line.
