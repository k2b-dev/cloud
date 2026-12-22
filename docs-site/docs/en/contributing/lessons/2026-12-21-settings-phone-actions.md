### Narrow screens cut off the change count in the settings example

- **What happened:** On a phone, only the end of the change count remained visible. A switch on each desktop row became a label on the phone. The overview also cut off the link to pending requests.
- **Root cause:** The settings page put draft actions beside the navigation in the header and used a separate read-only view for narrow rows. The overview put a status chip in the space reserved for filters, which keep their width.
- **Error class:** A responsive example loses information or controls when the available width changes.
- **Guard:** `head-media.browser.test.ts` checks both draft actions and the whole count at five widths. It changes a switch by touch and checks the same draft after a resize. `skill-recipe-states.browser.test.ts` checks that the overview keeps the link and warning legible on a phone.
