### Tabs beside a filled bar end cut the first tab and hid the open one

- **What happened:** In the Accounts group record at 390 px, with tabs and a filled bar end, the first tab showed cut ("Mer", "M") beside "More +3". With the third tab open, the open tab went into "More", and the end's words showed between "More" and the search.
- **Root cause:** `Tabs` counted a tab as shown when it stood on the first line of its wrapping row. The first tab always stands there, even when it is wider than the row, so it was cut instead of hidden. Tabs hid strictly from the end, so an open tab after them hid as well.
- **Error class:** An overflow rule that measures position instead of room keeps the first item visible and cuts it; an overflow from the end hides the item that must stay.
- **Guard:** `Tabs` now measures the widths: only tabs that fit whole show, the first one too, and the open tab takes the place after the tabs that leave it room. `tabs-room.browser.test.ts` builds the head of the group record and checks 390, 430 and 1440 px in Chromium and WebKit. `head-title.browser.test.ts` now checks that no shown tab lies outside its row, which it had counted as shown before.
