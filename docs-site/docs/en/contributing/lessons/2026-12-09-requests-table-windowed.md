### A time bound that measured the test page instead of the screen failed other pull requests at random

- **What happened:** The WebKit test "the largest page the server sends (100 requests) is ready within 1.5 s" in Accounts measured 1.43 to 1.69 s on main, so it failed at random and turned the gate of unrelated pull requests red (#6146, #6152). The request table also drew every row: 2,604 DOM nodes for 100 requests, and about 5 s and 24,879 nodes for 1,000 requests, which the test only recorded.
- **Root cause:** The time ran from the start of the navigation. The browser harness inlines about 5 MB of stylesheet, and WebKit spends most of the 1.5 s parsing it before the screen starts. The screen itself took about 0.7 s for 100 rows. Windowing the table did not change the navigation time, because that time was not the table's.
- **Error class:** A wall-clock bound that includes fixed work of the test harness, set close to the measured time, so the variance of a slower engine or a busy machine crosses it and the number does not say what it claims to measure.
- **Guard:** The harness marks `screen-start` before it renders, and the bound runs from that mark to the first drawn row. The table is now windowed (`Table virtual` with `paging`), so the work no longer grows with the rows: the 1,000-row test has the same 1.5 s bound and must draw exactly as many rows and DOM nodes as a page of 100. A further test scrolls to the end on desktop and phone, checks that the loading rows take a request's shape, that a failed page offers its retry there, and that the sticky head stays above the rows.

### A Tailwind fallback selector put the sticky table head under its rows

- **What happened:** In a windowed table with sticky first columns, the sticky head cell scrolled under the rows' sticky cells in Chromium.
- **Root cause:** The rule `:is(th, td)[data-sticky]` was compiled with a `:-webkit-any(th, td)` fallback. Chromium gives `:-webkit-any()` the specificity of a class, so the shared rule outranked the head's own `th[data-sticky]` rule and reset its higher `z-index`.
- **Error class:** A build-time selector fallback changes the specificity of a rule that other rules depend on.
- **Guard:** The rule lists `th[data-sticky], td[data-sticky]` instead of `:is()`, and the Accounts browser test checks with `elementFromPoint` that every head cell is on top after scrolling.

### A chip beside a status row's count cut the count on the phone

- **What happened:** On the phone the request list's head read "1.204 wart…" beside the chip "1180 warten über eine Woche", also on main. A count in a head must never be cut.
- **Root cause:** `StatusRow` kept its chips at their width and held the lead at about a word beside them (4.5 em), so on a narrow row the chips won and the lead was cut, even where the lead alone fitted the row.
- **Error class:** A shared component that settles a lack of room by cutting the words that carry the statement instead of moving what is secondary.
- **Guard:** Below 600 px of row the lead takes its own width and is cut only where it is longer than the row; chips without room beside it take a line of their own, and the row grows by that line. The `StatusRow` browser tests check this from 580 to 320 px with a long and a short lead, that a line under the lead starts on its edge, and that a row whose chips fit keeps its height; the Accounts test checks the count at 390 px (`scrollWidth <= clientWidth`).
