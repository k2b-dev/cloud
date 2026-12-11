### A Grids destruction test expired with the calendar

- **What happened:** From 11 December 2026 at 12:00 UTC on, the Grids certification failed with `RETENTION_PENDING` in "obsolete generations retain their complete audit identity outside the removed object". Every pull request that ran the certification was red, whatever it changed.
- **Root cause:** The test froze the process clock at a fixed date, one day after its fixture date. The restored copy, however, took its creation time from the storage clock, which keeps real time. Once real time passed the fixed date minus the one-day retention, the retention had not elapsed yet in the frozen clock.
- **Error class:** A test compares a frozen process clock with a timestamp that a database or external service writes in real time.
- **Guard:** The test now sets the clock relative to the copy's own `createdAt`, as the neighbouring retention-boundary test already does. Convention: when a timestamp comes from storage, derive the frozen time from that timestamp, never from a fixed calendar date.
