### Keep the day, claim and hit targets consistent in My work

- **What happened:** An overnight event could disappear, a held task offered another claim and hidden controls intercepted taps. When the query returned the overnight event, the dashboard tile first showed yesterday's start time as if it were this evening.
- **Root cause:** The query tested the start alone, the row dropped the whole-day flag and the actions ignored claim and pointer state. The tile reads the same query and was not part of the change.
- **Error class:** Projection and interaction state drift.
- **Guard:** Overview integration, grouping, rendering and browser tests cover midnight boundaries, claims and row hit targets. The tile's test cuts an event at midnight on both sides.
