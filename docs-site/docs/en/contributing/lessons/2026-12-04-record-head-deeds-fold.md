### A record's deeds squeezed its name to a few letters

- **What happened:** A `RecordHead` with four deeds and a "…" beside a long name cut the name to "Gat…" on the phone and to half a line on a laptop, while every deed stood whole. The line of a head that scrolled away did the same.
- **Root cause:** The head's row gave its deeds `flex: none` and left only the name to shrink. A bar's deeds fold into its "…" when room runs out (`bar-fold.ts`), but the record's head did not use that mechanism, because the fold only knew a bar's own parts.
- **Error class:** Fixed parts beside shrinking text.
- **Guard:** `watchFold` takes the parts of the row it measures, and the head and its line fold their deeds the last first into their "…" before the name shortens. `record-head-fold.browser.test.ts` checks it at 1440, 1024 and 390 px in Chromium and WebKit, and fails on the head without the change.
