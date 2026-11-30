### The calendar's now line ran under the entry it crossed

- **What happened:** In the day and week views of `Calendar`, the blue now line (`.k2b-calendar-now`, z-index 1) lay under the entries (bands, z-index 2; with the focus 5). Where a running entry covered the current minute, the line vanished behind it. The maintainer's rule for the approved calendar (grids-v2-neu v11) is the opposite: the hour lines behind the opaque entries, only the now line above them.
- **Root cause:** The layers of the time grid were set one by one as parts arrived; nothing stated their order as a whole, and no test looked at what is painted on top where an entry and the now line meet.
- **Error class:** A stacking order that no test pins: each layer's `z-index` is right on its own, and their relation drifts.
- **Guard:** `packages/ui/src/content/calendar-layers.browser.test.ts` hit-tests the week and the day view (Chromium and WebKit): at every hour line inside an entry the entry is on top, and at the now line over a running entry, also one with the focus, the now line is on top.
