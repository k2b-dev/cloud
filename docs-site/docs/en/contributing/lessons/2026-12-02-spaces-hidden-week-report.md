### A hidden week grid changed the phone calendar's date

- **What happened:** The calendar browser suite waited 30 seconds for the phone week to open October 10, while its URL stayed on September 28. The combined wrapper failed after 82 seconds.
- **Root cause:** The desktop week grid stayed mounted behind the phone agenda. With no layout width, it reported the first loaded day as visible and replaced the phone's selected week.
- **Error class:** A hidden layout publishes navigation state derived from zero-sized geometry; a combined browser wrapper obscures the failing view.
- **Guard:** `calendar-days.browser.test.ts` in `packages/ui` checks that a hidden grid reports no dates and opens at the requested week when revealed. The Spaces day/week wrapper runs each concern separately; scroll assertions wait for the snapped position and committed URL. The `test-waits`, `settle-reads`, and `browser-test-promises` checks guard synchronization.
