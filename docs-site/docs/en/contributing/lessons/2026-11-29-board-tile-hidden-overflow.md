### A board tile scrolled by 4 px, seen only in WebKit

- **What happened:** On the v2 start page, the tiles "Recently edited" and "Requests" each hold three one-line rows with an avatar or an action. Only the WebKit CI job failed: `measureV2Layout` reported that their row lines stop 8 px short of the right edge at 1920 px.
- **Root cause:** Three 40 px rows (plus their lines) need 122 px, but the body of a one-row tile has 118 px. The body scrolled by 4 px. Chromium's overlay scrollbar takes no room, so it hid the overflow. WebKit's classic scrollbar took 8 px off every row.
- **Error class:** A fixed-height box with `overflow: auto` whose content is a few pixels too tall. The box scrolls in every browser, but only a browser with classic scrollbars shows it in the layout.
- **Guard:** `board.browser.test.ts` requires that no tile body scrolls at 1024, 1440 and 1920 px, with three one-line rows with actions in a one-row tile. `page.shell.browser.test.ts` requires the same for the start page's first picture at every width. Both checks run in Chromium too. A tile's list rows are now 38 px, as in the mockup.
