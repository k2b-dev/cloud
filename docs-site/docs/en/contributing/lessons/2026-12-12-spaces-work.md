### Keep the day, claim and hit targets consistent in My work

- **What happened:** An overnight event could disappear, a held task offered another claim and hidden controls intercepted taps.
- **Root cause:** The query tested the start alone, the row dropped the whole-day flag and the actions ignored claim and pointer state.
- **Error class:** Projection and interaction state drift.
- **Guard:** Overview integration, grouping, rendering and browser tests cover midnight boundaries, claims and row hit targets.
