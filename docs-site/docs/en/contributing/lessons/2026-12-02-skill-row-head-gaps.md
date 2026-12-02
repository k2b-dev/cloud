### Mockups hid missing row and navigation contracts

- **What happened:** List titles shortened after one line, the tablet frame hid creating with its sidebar, and the standalone phone menu had no navigation sheet. Port guidance did not name the remaining row-column and complete-record-name gaps.
- **Root cause:** The starter fitted titles by width alone and drew only a menu trigger. The guidance treated mockup requirements as if the current primitives already supplied them.
- **Error class:** A mockup promises responsive behavior without separating the desired result from the library's current contract.
- **Guard:** `mockup-shoot.browser.test.ts` supplies negative and positive fixtures for title line limits and word breaks, clipped record names, stacked amount/action columns, missing drawer create actions, and missing standalone phone navigation. Non-fatal `shoot.mjs` warnings read documented `data-v2` roles; look rules 4, 5 and 11 name #5059 items 35–39 and temporary port choices. Visual and interaction review still owns language-specific break points, cross-row column alignment and opening/focus/return of the navigation sheet.
