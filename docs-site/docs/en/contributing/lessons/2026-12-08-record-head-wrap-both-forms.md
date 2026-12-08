### A record head ignored `wrap` in one of its two forms

- **What happened:** `RecordHead wrap` promises the full name at every width. In the start of a head `Bar` it did that, but as a pane's `head` (the tinted block of an open record) the name still ended in "…" after one line on desktop and two on the phone. Core's person and group panes passed `wrap` and still cut long names (#5059 item 37).
- **Root cause:** `RecordHead` renders two different components, a line and a block. Only the line read `wrap`; the block's title had no `data-wrap` and its stylesheet always clamped the name. The skill documented the gap instead of closing it.
- **Error class:** A component with several forms documents a prop for all of them, but only one form reads it, so the prop is silently ignored where the other form renders.
- **Guard:** Test: `record-head-fold.browser.test.ts` checks `wrap` in the block form: the longest name stands whole at 1440 and 390 px and in a sweep from 320 to 1500 px, nothing moves from the server's page to the hydrated one, and a short name keeps one line and every deed. Convention: when a prop of a multi-form component changes, check it in every form.
