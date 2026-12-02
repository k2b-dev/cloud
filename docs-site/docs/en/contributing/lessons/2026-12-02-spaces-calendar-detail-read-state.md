### Opening one entry cleared the calendar's incomplete warning

- **What happened:** Opening an entry successfully cleared the all-Spaces calendar's truncated or failed warning, although the rest of the calendar was still incomplete.
- **Root cause:** The detail read reused the calendar read path, which replaced the calendar's completeness state with the result for only the entry's time range.
- **Error class:** A secondary read overwrites a primary read's state.
- **Guard:** The browser tests `a successful detail read preserves the calendar's truncated warning` and `a successful detail read preserves the calendar's failed warning` in `packages/spaces/src/frontend/calendar/cloud-calendar.browser-suite.ts` open an entry, wait for its details, and assert that the original warning remains.
