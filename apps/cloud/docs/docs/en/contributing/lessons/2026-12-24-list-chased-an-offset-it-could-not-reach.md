### A list chased an offset it could not reach

- **What happened:** A long list with a `restoreKey` stayed empty on a phone with "Maximum call stack size exceeded". It had been left at its end and came back with fewer rows.
- **Root cause:** The effect that restores the place sets `scrollTop` to the end of the rows it has and reads the position again until both are equal. Rows on a phone are seldom a whole number of pixels high, and the browser rounds the offset. The two were never equal, and each reading ran the effect again.
- **Error class:** A loop that ends only when the browser returns exactly the value it was given.
- **Guard:** `virtual-list.browser.test.ts` restores a place beyond the end with rows of 40.37 px. The list now reads again only when setting the offset moved it.
