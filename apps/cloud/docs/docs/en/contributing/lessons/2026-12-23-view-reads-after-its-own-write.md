### A deleted card stayed on the board

- **What happened:** A task was deleted from its open details. The server confirmed it and the details closed, but the card stayed on the board until the page was loaded again. In the calendar, a short event over midnight cut the date that the open night writes at 00:00 in half.
- **Root cause:** Every change in the details tells the page to read again, except the two that also close them: delete and "Move to another Space". Closing reads nothing, so the board waited for the live update, and without a live connection none came. The calendar writes the next date below the midnight line without a look at the entries drawn there.
- **Error class:** A person's own write that only a live update makes visible.
- **Guard:** `detail-leaves-view.behavior.test.tsx` deletes and moves an item without a live connection and expects that the details close and the view reads again. The calendar's day test draws entries before, at and over midnight on a wide screen and on a phone, and expects that no entry covers a part of the date.
