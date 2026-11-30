### A scrolling month hid today's week and let the phone head cover its arrows

- **What happened:** In Spaces on Monday 30 November 2026, the month view opened on November with today's week just below the
  bottom edge, at 1440 px and at 390 px. On a 390 px phone, "Today" covered the next arrow once the head carried "Filter" and a
  count.
- **Root cause:** The scrolling month sized its rows for five weeks, but a month can span six: November 2026 starts on Monday
  26 October. On the phone, the navigation could shrink below its arrows (`flex: 1 1 0; min-width: 0`), so the head content stayed
  in the first row and the arrows spilled under "Today". Six rows also exposed a mount defect: the track kept the first paint's
  height when mount set its scroll position, so the browser clamped it a few pixels short of the month, and the month moved back to
  its first week when the next weeks arrived, over the reader's own scroll.
- **Error class:** A layout sized for the common case of a calendar grid (five weeks) rather than its largest one, and a flex
  item allowed to shrink below the controls it holds.
- **Guard:** `calendar-month.browser.test.ts` ("first picture of a six-week month") pins the clock to 30 November 2026, loads
  the weeks Spaces loads, and checks that mount puts the month's first week exactly on top, that today's cell lies inside the
  scroll area at 1440 px and 390 px, and that at 390 px the head has no overlap or spill and both arrows take clicks.
