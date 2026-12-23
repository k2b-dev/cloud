### A phone table mounted every row inside a split

- **What happened:** The outgoing mail log drew all 33 loaded rows on a phone. Further pages could load before the reader reached them.
- **Root cause:** A table rule enabled horizontal scrolling on a pane inside a stacked split. The browser then computed vertical overflow as `auto`. The table measured that pane at the full height of its contents while the split scrolled.
- **Error class:** A child with an unconstrained height masks the actual scroll area.
- **Guard:** `virtual-list.browser.test.ts` checks the mounted row count, paging, and a width change in a phone split. It covers a short first page that grows and a grouped page that already overflows.
