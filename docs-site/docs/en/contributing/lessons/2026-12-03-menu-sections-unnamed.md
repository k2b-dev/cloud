### Only the last section of a menu was named for assistive technology

- **What happened:** A v2 `Menu` with several sections showed a heading over each, but only the last `group` carried `aria-labelledby`. A screen reader announced the other sections as unnamed groups. Found while building `Menu columns`.
- **Root cause:** The behaviour layer names a group by its heading once the heading is on the page; when several sections mount in the same moment, only the last group received the name. The choice sections already set the name themselves, the plain sections did not.
- **Error class:** An accessible name is left to a library that assigns it once per batch, so all but one element of a batch stay unnamed.
- **Guard:** Test: `menu-columns.browser.test.ts` expects each of three sections as a `group` named by its heading, in Chromium and WebKit. Every section now sets `aria-labelledby` to its heading itself, as a choice section does.
