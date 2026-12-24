### A switch pushed the other cells down

- **What happened:** A switch with a visually hidden label shifted the text in the other cells down by 10 px in Chromium. WebKit made the row taller. The left edge of the focus ring disappeared in both browsers.
- **Root cause:** The label supplied a baseline at the bottom of its hit area. The cell also clipped the ring at the text edge.
- **Error class:** A control changes the baseline or loses part of its focus ring in a column with a fixed width.
- **Guard:** `table-mark-centre.browser.test.ts` measures the row height and the position of a switch and a checkbox beside the text. It checks that focus leaves room for the ring without moving either control.
