### Values of a finalised Grids list touched the line of their column

- **What happened:** In a finalised record the names and numbers of the line items touched the edge of their column, and one long name moved the amounts out of view. In a draft, a long name was cut in the middle of a letter without "…".
- **Root cause:** The cells had no inner distance of their own, because the field in each cell brings it. A finalised record puts the plain value into the same cell. The draft was the only state anybody measured.
- **Error class:** A container leaves its spacing to a control that is missing in another state.
- **Guard:** `record.browser.test.ts` measures the distance of every value to its line in a draft and in the finalised record, and that no list scrolls sideways because of a long name. `input-subtle.browser.test.ts` checks that a subtle field ends a cut value with "…" at rest and not in the focus.
