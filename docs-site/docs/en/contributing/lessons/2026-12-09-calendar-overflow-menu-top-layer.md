### A calendar week's "+n" menu was cut by its own scrollport in a narrow Main

- **What happened:** In the week view without `dayHours`, a timed overlap's "+n" menu (14 rem wide) opens toward the day's start. With an `md` Detail column beside it at 768 px (mouse) or 820 px (touch tablet), Main was narrower than the menu and its offset, so the time grid's scroll container cut its start edge and its entries could not be reached (#1465).
- **Root cause:** The menu was absolutely placed inside `.k2b-calendar-time-grid__scroll`, which has `overflow: auto`. The newer day and week views (`dayHours`) already used a popover in the top layer (`CalendarOverflow`), but the older time grid did not.
- **Error class:** A floating menu drawn inside a clipping scroll container, so a narrow container cuts it although the window has room.
- **Guard:** The menu is a `popover="auto"` in the top layer, placed beside its button and inside the window by `placeCalendarPopover`. `calendar-detail-trail.browser.test.ts` opens it at 768 px and 820 px beside an `md` column and checks in Chromium and WebKit that it lies inside the window and that each edge's middle hits the menu itself.
