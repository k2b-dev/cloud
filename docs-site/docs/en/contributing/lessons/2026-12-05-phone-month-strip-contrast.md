### Measure contrast where axe cannot decide it

- **What happened:** On the phone, the Spaces month strip drew the days of the next month below 4.5:1 contrast. The calendar's axe scan stayed green.
- **Root cause:** The contrast pass replaced the pale neutral tokens in the calendar port but missed the strip's adjacent-month rule. axe left most of these day cells as undecided, so its scan reported none or only one of them, depending on the date.
- **Error class:** An accessibility scan that only reports the cells it can decide hides a pale token.
- **Guard:** The Spaces calendar accessibility group measures every day number of the phone month strip against its surface in light and dark mode (at least 4.5:1). It also requires the fixture to show adjacent-month days after today.
