### A device list drew lines between its entries once it became a virtual list

- **What happened:** In #6097, the paired devices on the account's security page changed from a `List` to a
  `VirtualList`. The rows then drew a thin line between them. The layout rules of the account pages failed in CI at
  390 px. The local checks ran only the app-approval tests, which do not measure the security page.
- **Root cause:** In `packages/ui/src/v2/v2.css`, rows of two or three lines with a lead in a `VirtualList` draw a
  subtle line from their text on, as a conversation list in a pane does. A `List` in a section draws none (rule 9).
  The virtual rule did not ask where the list stands.
- **Error class:** A component that is swapped for its virtual form keeps a look made for another place, and the
  change is checked only where the component is defined, not where it is used.
- **Guard:** Virtual rows inside a section draw no line. `packages/ui/src/v2/virtual-row-lines.browser.test.ts` checks
  both places. Before a list component changes, run the browser tests of every screen that renders it.
