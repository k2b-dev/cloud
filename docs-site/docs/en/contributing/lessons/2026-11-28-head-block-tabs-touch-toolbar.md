### Tabs in a head block stood directly on the toolbar under them

- **What happened:** In a pane head with tabs above its toolbar (gateway-ops Läufe), the toolbar's controls started 1 px above the tabs' line. Valentin: "jetzt kleben die Tabs direkt am Filter … da muss schon ein Gap sein".
- **Root cause:** The head block (#4537) gave its first row exactly the head's 48 px and its toolbar no space above. A path or a title sits in the middle of that row, but tabs draw their line at the row's bottom edge (with `margin-bottom: -1px`), so nothing parted the line from the controls below.
- **Error class:** A layout that stacks two rows tuned for parts centred in their row, with one part that draws at its row's edge.
- **Guard:** Below 1200 px of pane, tabs in a block keep the head's 48 px with 8 px below, and the first row grows to hold them (`minmax(48px, auto)`); the end stays on the tabs' middle. `head-block.browser.test.ts` checks the gap of 8 to 12 px at 390 and 1024 px and the shared row at 1440 px, on the server's page and the hydrated one. It measured −1 px before the fix.
