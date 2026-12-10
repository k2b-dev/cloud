### Reserve comfortable room without raising a drag limit

- **What happened:** A workspace kept its wide sidebar while a table's column fell below its preferred width, even though the sidebar's rail would have left enough room.
- **Root cause:** The sidebar's room calculation counted only each column's minimum. Raising that minimum also prevented the person from dragging the column narrower.
- **Error class:** One size constraint serves both automatic layout and a person's resize limit.
- **Guard:** `pane-preferred-width.browser.test.ts` checks the sidebar, column widths and unchanged drag minimum, including server rendering, a narrow window, a closed detail and initially nested splits with an optional side pane and explicit preferences equal to or below the minimum, in Chromium and WebKit.
