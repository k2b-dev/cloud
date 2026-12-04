### An open record beside a top did not scroll on the phone

- **What happened:** On the phone, a page with a `Workspace top` and a record open beside its list did not scroll: a finger over the record moved nothing, its head and rows stood still, and a head that scrolls away (`Pane headScrolls`) never went.
- **Root cause:** With a `top`, the main column is the page's scroll on the phone and the split under it grows with its panes. While a detail is the page the top gives way, but the main column stayed the scroll; the detail, which takes the rest of the split's height and scrolls in its own column, then had no height to scroll in. The watch of the head looks at that column.
- **Error class:** A layout rule keyed to one part keeps applying after the state that part stood for has gone.
- **Guard:** While a detail is the page, the main column with a top hands the scroll back to the split, as without a top (v2.css). `head-scrolls-top.browser.test.ts` scrolls an open record beside a top at 390 px in Chromium and WebKit and checks that the record's own column scrolled, the main column did not, the way back stayed and the head went. It failed without the change.
