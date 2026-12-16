### Check the visible value inside a control

- **What happened:** Narrow records hid amounts and timestamps. Dialog titles and selected account names lost the words that distinguished them.
- **Root cause:** A fixed column or a single line could fit the container while clipping the text inside. Folding the header actions also changed how much room the timestamp had.
- **Error class:** Truncation of essential information in responsive layouts.
- **Guard:** Browser tests measure chip text and amount lines, compare record geometry before and after hydration, check the plain dialog title and its hint, and verify a single selection before and after its list loads.
