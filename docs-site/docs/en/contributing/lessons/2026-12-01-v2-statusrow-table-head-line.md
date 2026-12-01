### A table head was separated from its toolbar

- **What happened:** A toolbar and its table column labels drew separate closing lines, splitting one head block into two.
- **Root cause:** Toolbar borders did not account for an immediately following table head.
- **Error class:** Adjacent primitives independently draw a boundary owned by their shared block.
- **Guard:** `packages/ui/src/v2/table-head-line.browser.test.ts` checks standalone status rows, combined head blocks and inline status rows at 1440 and 390 px, including the phone list and ordinary list boundaries.
