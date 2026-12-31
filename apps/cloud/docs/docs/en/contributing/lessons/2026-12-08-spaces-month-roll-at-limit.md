### The Spaces month stopped short of a month's first week at the 366-day limit

- **What happened:** The scrolling Spaces month holds at most 366 days. After about eleven months of scrolling, Next to a loaded month glided toward its first week, then waited for weeks below that never came. The month's first week stayed a row or more below the top (#1085).
- **Root cause:** `calendarBlock` returned no block past `CALENDAR_MAX_DAYS`, so the host settled the load without moving the end. The month then counted that end as reached, while a glide that needed rows past it kept waiting for them.
- **Error class:** A bounded window that stops at its bound instead of moving with the reader, so a view that waits for the next part waits forever.
- **Guard:** The calendar is not a window any more that grows to a bound. It shows any day at once and asks for the days of the picture, so no view waits for a part that never comes. In `space-calendar.browser.test.ts`, sixty quick steps reach a week more than a year away and cost at most three reads. `calendar-days.behavior.test.ts` checks that a refresh never asks for more than a year.
