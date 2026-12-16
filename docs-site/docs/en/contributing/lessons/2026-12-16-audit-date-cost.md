### A page of audit events exceeded its render budget

- **What happened:** Rendering 100 audit events in WebKit took more than the 1.5 seconds allowed for the activity page.
- **Root cause:** Each event created its own day formatter and converted its time through a separate timezone helper. Subtracting 24 hours to find yesterday also skipped a calendar day after the spring clock change.
- **Error class:** Repeated date conversion in a list and fixed durations for calendar arithmetic.
- **Guard:** Create day and clock formatters once per page. The activity browser test keeps the same render budget and row count. The audit rows test checks midnight and yesterday after a 23-hour Sunday in Berlin.
