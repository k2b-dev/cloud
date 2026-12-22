### Keep the spacing of a section when a list becomes virtual

- **What happened:** A line appeared between NATS consumers after their list switched to virtual rows.
- **Root cause:** A virtual slot sits between the list and each row. The section selector missed that slot, and only rows with a leading mark had their own rule.
- **Error class:** A layout selector depends on a direct child across a component boundary.
- **Guard:** The section rule includes virtual slots. The browser test in `virtual-row-lines.browser.test.ts` checks both the border and the inset divider inside a section and in a pane.
