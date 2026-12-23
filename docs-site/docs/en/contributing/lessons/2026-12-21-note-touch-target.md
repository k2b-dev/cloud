### Leaving a note swallowed the first tap on the next field

- **What happened:** Tapping a checkbox below a Markdown field closed the editor but left the checkbox unchanged.
- **Root cause:** Touch browsers can deliver pointerup before the synthetic mouse events that move focus. Collapsing the editor during that move placed the checkbox above the finger.
- **Error class:** A layout change between pressing and releasing a control changes its hit target.
- **Guard:** The Grids record browser test edits a long note, taps the checkbox once and checks the value and the retained draft at both phone widths and on desktop.
