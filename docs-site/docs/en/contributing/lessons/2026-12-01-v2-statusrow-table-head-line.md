### A table head was separated from its toolbar

- **What happened:** A toolbar and its table column labels drew separate closing lines, splitting one head block into two.
- **Root cause:** Toolbar borders did not account for a following table head. The first implementation tested first-child inside :has(), which counts empty island wrappers, and removed the line of every toolbar in the slot, including a preceding FilterBar.
- **Error class:** Adjacent primitives independently draw a boundary owned by their shared block.
- **Guard:** `packages/ui/src/v2/table-head-line.browser.test.ts` checks standalone status rows, combined head blocks and inline status rows at 1440 and 390 px, including the phone list and ordinary list boundaries. The existing islands suite compares these layouts beside empty islands; the FilterBar wrapping and log-list screen suites preserve toolbar heights and pane alignment.
