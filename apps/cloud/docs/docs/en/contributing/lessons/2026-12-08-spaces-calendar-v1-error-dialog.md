### A calendar view that could not load opened a v1 dialog

- **What happened:** When a Space calendar could not load the view or days a reader chose, the v2 calendar kept its days but opened the old v1 error dialog over the page, with only "Close". The other Spaces reads already said so in a toast with "Try again".
- **Root cause:** The calendar's navigation query reported its failure with the v1 `prompts.error` when the calendar moved to v2. It has no toast of its own, and nothing handed it the page's.
- **Error class:** A v2 screen reports a failure through a v1 dialog, so the reader loses the page to a modal and has no way to try again.
- **Guard:** `useSpacesCalendarQuery` now needs the route's `retryToast`, so a caller cannot leave it out. `calendar-navigation.behavior.test.ts` checks that a failed step forward and a failed Back each reach the toast, and that its Retry opens the requested days in the same history entry. The month browser suite fails a week view at 1440 and 390 px and needs no dialog, the toast, and a working "Try again". Both failed before the fix.
