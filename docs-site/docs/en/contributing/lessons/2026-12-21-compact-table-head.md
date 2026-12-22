### A table inside a group pushed the following content down

- **What happened:** The column headings of a small table grew from 20 to 36 px on desktop and phone.
- **Root cause:** A general rule for table headers set the height after the group had set it on each cell.
- **Error class:** A shared style overrides the more compact layout of its container.
- **Guard:** `screens.browser.test.ts` measures the service request table and the content below it at two widths and two pixel densities. The group now sets the height used by the shared header rule.
