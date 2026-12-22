### A menu beside a virtual row made the browser restyle every line

- **What happened:** Switching folders in a large list took extra time even when the visible rows kept their size and position.
- **Root cause:** Rules for the last row of a static list made the browser track sibling changes in every virtual slot. An unrelated highlight for quoted passages also applied to the entire page.
- **Error class:** A selector makes unrelated content participate in a style update.
- **Guard:** `island-css-cost.browser.test.ts` counts the elements Chromium restyles when menus appear beside rows at both screen widths. Adding lines to each row must leave the count unchanged. `virtual-feed.render.test.tsx` limits the passage highlight to each feed item and its descendants.
